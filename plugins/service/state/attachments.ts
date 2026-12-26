import { unwatchFile, watchFile } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { checkDirectory, regularFile } from "@just-run/paths";
import { digest } from "@just-run/contracts/json";
import type { AttachedPin, openCatalog } from "./catalog.ts";
import { moduleParts } from "@just-run/contracts";
import { archiveId, isDigest, publishFile, restoreArchive, saveArchive } from "./archive.ts";
import { frozenSource, prepareHostedAction } from "./hosted-action.ts";
import { manifestInput } from "../manifest-input.ts";
import { selectDependency } from "@just-run/sources/resolve";
import { checkRuntime } from "@just-run/sources/release";
import { type DependencyRef } from "@just-run/sources/references";
import { readDependencies } from "@just-run/sources/dependencies";
import { readAll, type FullManifest } from "@just-run/declarations/manifest";
import { checkName, text, isStringArray, object, type Binding, type Quotas } from "@just-run/contracts";
import { serviceEntries } from "@just-run/declarations/services";
import { isStoredRule, triggerRule, type Rule } from "../host/trigger-rules.ts";

type Catalog = Awaited<ReturnType<typeof openCatalog>>;
type Target = { manifest: string; alias?: string; name?: string; entry?: string; dev?: boolean };
type Copy = Awaited<ReturnType<typeof mkdtempDisposable>>;
type Selection = { name: string; entry: string; manifest: string; alias?: string; dev: boolean };
type Grant = {
  target: Selection;
  scope: string;
  actions: string[];
  rules: Rule[];
  watch: string[];
  revisions: Record<string, string>;
  archives: Record<string, string>;
};

function parseTarget(input: unknown): Target {
  const raw = manifestInput(input, "接入目标");
  if (Object.keys(raw).some(k => !["name", "manifest", "alias", "entry", "dev"].includes(k))
    || raw.dev !== undefined && typeof raw.dev !== "boolean") throw new Error("接入需要 manifest 和可选的 name、alias、entry、dev");
  const field = (key: string) => raw[key] === undefined ? undefined : text(raw[key], key);
  return { manifest: text(raw.manifest, "manifest"), name: field("name"), alias: field("alias"), entry: field("entry"), dev: raw.dev };
}

// 开发重载的 scope 和 .grants 文件的修订都覆盖完整目标；只在持久化边界保留原键。
function storedTarget({ name, manifest, alias, entry, dev }: Selection) {
  return { name, project: manifest, alias, entry, dev };
}

// refs 只用来辨认已校验的具名依赖。摘要保留原声明（含 dev 和版本简写），不遍历示例等普通数据。
function frozenManifest({ doc, plugins, refs }: FullManifest) {
  let bindings: typeof plugins | undefined;
  for (const [alias, ref] of Object.entries(refs)) {
    if (typeof ref === "string" || !("release" in ref)) continue;
    const spec = plugins[alias];
    if (!object(spec) || !Object.hasOwn(spec, "release")) continue;
    const { release, ...rest } = spec;
    bindings ??= { ...plugins };
    bindings[alias] = { project: release, ...rest };
  }
  return bindings ? { ...doc, plugins: bindings } : doc;
}

async function providerOf(manifest: string, alias?: string) {
  // 开发授权摘要覆盖提供方整份清单。使用方只提供别名与锁，不参与该摘要。
  if (!alias) return { provider: await readAll(manifest), source: manifest, kind: "source" };
  const owner = await readDependencies(manifest);
  const ref: DependencyRef | undefined = Object.hasOwn(owner.refs, alias) ? owner.refs[alias] : undefined;
  if (!ref) throw new Error("未声明项目依赖 " + alias);
  const { file, pin, doc, packageVersion } = await selectDependency(manifest, alias, ref);
  const provider = await readAll(file, doc);
  if (pin) {
    // 发行清单把入口和资源都列为制品。按声明排除入口，随包的脚本也可以是运行时资源。
    const resources = new Set(Object.keys(pin.artifacts));
    for (const group of [pin.exports.actions, pin.exports.cli]) {
      for (const entry of Object.values(group ?? {})) {
        const ref = typeof entry === "string" ? entry : entry.module;
        resources.delete(moduleParts(ref, provider.file).path.replace(/^\.\//, ""));
      }
    }
    provider.doc.resources = [...resources];
  }
  return { provider, source: ref, packageVersion, kind: pin ? "release" : typeof ref === "string" ? "source" : "package" };
}

async function prepare(host: string, copies: Map<string, Copy>, input: Target, limits: Quotas) {
  const manifest = await realpath(resolve(dirname(host), input.manifest));
  const { provider, source, kind, packageVersion } = await providerOf(manifest, input.alias);
  checkRuntime(provider.doc.runtime, provider.file);
  const entries = serviceEntries(provider.doc, provider.file);
  const name = input.name ?? input.alias ?? provider.name;
  const entry = input.entry ?? provider.doc.defaultService;
  const selection = typeof entry === "string" && entries.get(entry);
  if (!selection || typeof entry !== "string") throw new Error("请用 entry 选择服务入口：" + [...entries.keys()].join("、"));
  const target = { name, manifest, alias: input.alias, entry, dev: input.dev === true };
  checkName(name, "name");
  if (target.dev && kind !== "source") throw new Error("仅本地源码项目可开启开发重载");
  const { actions, triggers } = selection;
  const exports = provider.doc.exports;
  const table = object(exports) && exports.triggers;
  const rules = triggers.map(id => triggerRule(id, object(table) && table[id], actions, limits, name));
  const prepared = new Map<string, Awaited<ReturnType<typeof prepareHostedAction>>>();
  for (const action of actions) {
    const copy = await mkdtempDisposable(join(tmpdir(), "jr-attach-"));
    copies.set(action, copy);
    prepared.set(action, await prepareHostedAction(copy.path, {
      owner: input.alias ? manifest : host, alias: input.alias ?? name, action, source, provider, packageVersion, attachment: name,
    }, limits));
  }
  const access = [...prepared.values()].map(item => item.development());
  const frozen = storedTarget(target);
  const scope = digest([frozen, provider.file, frozenManifest(provider), frozenSource(source), packageVersion, access]);
  const watch = target.dev ? [...new Set([manifest, provider.file, ...access.flatMap(item => item.watch)])] : [];
  const revisions = Object.fromEntries([...prepared].map(([action, item]) => [action, item.fingerprint]));
  const archives = Object.fromEntries([...prepared].map(([action, item]) => [action, archiveId(item.archive)]));
  const stored = { target: frozen, scope, actions, rules, watch, revisions, archives };
  return { grant: { ...stored, target }, stored, prepared, kind, version: packageVersion ?? provider.version };
}

function actionDigests(value: unknown, actions: string[]): value is Record<string, string> {
  return object(value) && Object.keys(value).length === actions.length
    && actions.every(name => Object.hasOwn(value, name) && isDigest(value[name]));
}

// 授权凭据单独保存在宿主控制的目录。快照只有内容摘要，不能通过更改快照指定新的源码位置。
async function readGrant(dir: string, id: string): Promise<Grant> {
  if (!isDigest(id)) throw new Error("接入授权标识错误");
  const path = join(dir, id + ".json");
  await checkDirectory(dir, dir);
  if (!await regularFile(path)) throw new Error("缺少原接入授权 " + id);
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!object(value) || digest(value) !== id) throw new Error("接入授权摘要不符");
  const { name, entry, manifest, alias, dev } = parseTarget(value.target);
  const { scope, actions, watch, rules, revisions, archives } = value;
  if (!name || !entry || !isAbsolute(manifest) || dev === undefined || !isDigest(scope)
    || !isStringArray(watch) || watch.some(path => !isAbsolute(path) || path.includes("\0")) || (!dev && watch.length)
    || !isStringArray(actions) || !actions.length || new Set(actions).size !== actions.length
    || !actionDigests(revisions, actions) || !actionDigests(archives, actions)
    || !Array.isArray(rules) || !rules.every(isStoredRule) || new Set(rules.map(rule => rule.name)).size !== rules.length
    || rules.some(rule => rule.actions.length !== actions.length || rule.actions.some(action => !Object.hasOwn(revisions, action)))) {
    throw new Error("接入授权缺少有效目标、规则或动作归档");
  }
  checkName(name, "name");
  checkName(entry, "entry");
  for (const action of actions) checkName(action, "actions");
  return { target: { name, entry, manifest, alias, dev }, scope, actions, watch, rules, revisions, archives };
}

async function approve(dir: string, grant: Awaited<ReturnType<typeof prepare>>["stored"]) {
  const id = digest(grant);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await checkDirectory(dir, dir);
  const path = join(dir, id + ".json");
  if (await regularFile(path)) await readGrant(dir, id);
  else await publishFile(path, JSON.stringify(grant));
}

export async function openAttachments(host: string, state: string, catalog: Catalog, savedIds: string[] = []) {
  const dir = state + ".grants";
  const active = new Map<string, Grant & { revision: string }>();
  const errors = new Map<string, string>();
  const watching = new Map<string, () => void>();
  const groups = Map.groupBy(catalog.attached(), pin => pin.grant);
  if (groups.size !== savedIds.length || !savedIds.every(id => groups.has(id)) || new Set(savedIds).size !== groups.size) {
    throw new Error("接入授权与当前绑定不一致");
  }

  // 授权缺失时保留原标识与动作，不能把一次缺件永久保存成解绑，也不能让其他入口接管。
  const missing = new Map<string, { name: string; actions: string[] }>();
  const names = new Set<string>();
  for (const id of savedIds) {
    const pins = groups.get(id)!;
    const name = pins[0].attachment;
    if (names.has(name) || pins.some(pin => pin.attachment !== name)) throw new Error("接入名称与绑定不一致");
    names.add(name);
    try {
      const grant = await readGrant(dir, id);
      if (name !== grant.target.name || pins.length !== grant.actions.length
        || pins.some(pin => grant.revisions[pin.name] !== pin.digest)) throw new Error("接入动作与授权不一致");
      active.set(name, { ...grant, revision: id });
    } catch {
      missing.set(id, { name, actions: pins.map(pin => pin.name) });
    }
  }

  async function restore(pins: Iterable<AttachedPin>) {
    // 本轮按摘要核验一次授权（含缺件），不共享动作归档的校验结果或执行副本。
    const history = new Map<string, Grant | undefined>();
    for (const { name, grant: id, digest: revision, version, attachment } of pins) {
      if (missing.has(id)) continue;
      const current = active.get(attachment)?.revision === id;
      if (!current && !history.has(id)) history.set(id, await readGrant(dir, id).catch(() => undefined));
      const grant = current ? active.get(attachment) : history.get(id);
      if (!grant) continue;
      let copy: Copy | undefined;
      try {
        if (grant.revisions[name] !== revision || attachment !== grant.target.name) throw new Error("原动作不在授权范围");
        copy = await mkdtempDisposable(join(tmpdir(), "jr-restore-"));
        const binding = await restoreArchive(dir, copy.path, grant.archives[name], revision, version);
        catalog.retain(id, attachment, name, binding, copy, true);
        copy = undefined;
      } catch {
        if (current) {
          errors.set(attachment, "接入原件缺失、不可加载或摘要不符，请核对授权和归档");
        }
      } finally {
        await copy?.remove();
      }
    }
  }

  function watch(grant: Grant, reload: (name: string) => void) {
    const { name } = grant.target;
    watching.get(name)?.();
    if (!grant.watch.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => reload(name), 100).unref();
    };
    for (const file of grant.watch) watchFile(file, { interval: 350, persistent: false }, changed);
    watching.set(name, () => {
      clearTimeout(timer);
      for (const file of grant.watch) unwatchFile(file, changed);
      watching.delete(name);
    });
  }

  function owner(action: string) {
    for (const grant of active.values()) if (Object.hasOwn(grant.revisions, action)) return grant.target.name;
    for (const item of missing.values()) if (item.actions.includes(action)) return item.name;
  }

  return {
    active, owner, watch, errors, restore,
    close() { for (const stop of watching.values()) stop(); },
    snapshot() {
      const ids = Array.from(active.values(), grant => grant.revision).concat([...missing.keys()]);
      return ids.length ? ids : undefined;
    },
    inspect() {
      const rows = [...active.values()].map(grant => ({
        name: grant.target.name, entry: grant.target.entry, actions: grant.actions.slice(),
        rules: grant.rules.map(rule => rule.name), revision: grant.revision, dev: grant.target.dev,
        error: errors.get(grant.target.name),
      }));
      for (const [revision, { name, actions }] of missing) rows.push({
        name, entry: "", actions: actions.slice(), rules: [], revision, dev: false,
        error: "缺少或无法核对原接入授权，请补回对应的 .grants 文件后重启",
      });
      return rows;
    },
    detach(name: string) {
      const grant = active.get(name);
      if (!grant) throw new Error("未接入项目 " + name);
      for (const action of grant.actions) catalog.active.delete(action);
      watching.get(name)?.();
      errors.delete(name);
      active.delete(name);
    },
    async stage(input: unknown, confirm?: string, devReload = false) {
      const request = parseTarget(input);
      const copies = new Map<string, Copy>();
      const dispose = async () => { await Promise.all([...copies.values()].map(copy => copy.remove())); };
      try {
        const candidate = await prepare(host, copies, request, catalog.limits);
        const { grant, stored, kind, version, prepared } = candidate;
        const { actions, rules, target } = grant;
        const current = active.get(target.name);
        if ([...missing.values()].some(item => item.name === target.name)) throw new Error("请先补回原接入授权");
        if (current && (current.target.manifest !== target.manifest || current.target.alias !== target.alias)) {
          throw new Error("接入名称已被其他清单或别名使用：" + target.name);
        }
        for (const action of actions) {
          if (catalog.active.has(action) && (!current || !Object.hasOwn(current.revisions, action))) {
            throw new Error("动作名称冲突：" + action);
          }
        }
        const revision = digest(stored);
        const contracts = new Map([...prepared].map(([name, action]) => [name, action.settings]));
        const preview = {
          ...target, version, kind, revision, previous: current?.revision, actions,
          removed: current?.actions.filter(action => !prepared.has(action)) ?? [],
          rules: rules.map(({ name, objects, when, actions }) => ({ name, objects, when, actions })),
          uses: Object.fromEntries([...contracts].map(([name, settings]) => [name, settings.uses ?? {}])),
        };
        if (devReload && (!current?.target.dev || current.scope !== grant.scope)) throw new Error("变更超出开发授权范围");
        if (confirm !== undefined && revision !== confirm) throw new Error("接入修订已变，请重新预览");
        return {
          grant, preview, current, contracts, dispose,
          async activate() {
            if (!devReload && !confirm) throw new Error("接入需要确认修订");
            // 在任何模块求值前保存选定的文件，失败不发布新授权。按动作复用仍在用的副本。
            for (const [name, item] of prepared) {
              await saveArchive(dir, copies.get(name)!.path, item.archive, grant.archives[name]);
            }
            const bindings = new Map<string, Binding>();
            for (const [name, item] of prepared) {
              const known = catalog.cached(name, item.fingerprint);
              bindings.set(name, known ?? await item.activate());
            }
            await approve(dir, stored);
            return function commit() {
              for (const action of current?.actions ?? []) catalog.active.delete(action);
              for (const [name, binding] of bindings) {
                const reuse = catalog.cached(name, grant.revisions[name]);
                catalog.retain(revision, target.name, name, binding, reuse ? undefined : copies.get(name));
                if (!reuse) copies.delete(name);
              }
              active.set(target.name, { ...grant, revision });
              errors.delete(target.name);
            };
          },
        };
      } catch (error) {
        await dispose();
        throw error;
      }
    },
  };
}
