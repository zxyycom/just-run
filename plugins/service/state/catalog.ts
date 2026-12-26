import { hash } from "node:crypto";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { digest } from "@just-run/contracts/json";
import { loadBinding } from "@just-run/local/modules";
import { isDigest } from "./archive.ts";
import { frozenSource, prepareHostedAction, readHostedActions } from "./hosted-action.ts";
import { hasManifest, manifestInput } from "../manifest-input.ts";
import { selectDependency } from "@just-run/sources/resolve";
import { readDependencies } from "@just-run/sources/dependencies";
import { checkName, object, type Binding, type Quotas, type Registry, readQuotas } from "@just-run/contracts";

export { digest };

// 不保存模块路径或代码。恢复只从当前受信文件找候选，并在 import 前验证。
type Version = { name: string; version: string; digest: string };
// project: true 和 project: 前缀属于快照、批次与待办共用的冻结协议，不是清单路径。
export type AttachedPin = Version & { project: true; grant: string; attachment: string };
type Pin = AttachedPin | Version & { project?: true; grant?: undefined; attachment?: undefined };
export type Versions = Readonly<Record<string, string>>;
export type CatalogState = { versions: Pin[]; active: Versions; attachments?: string[] };
type Copy = Awaited<ReturnType<typeof mkdtempDisposable>>;
type References = Iterable<[name: string, version: string]>;

// 历史快照和发行绑定以公开版本查找；可重载的项目按实现查找。
function token(pin: Pin) {
  return pin.project ? "project:" + pin.digest : pin.version;
}

function isPin(value: unknown): value is Pin {
  return object(value) && typeof value.name === "string" && typeof value.version === "string"
    && isDigest(value.digest) && (value.project === undefined || value.project === true)
    && (value.grant === undefined ? value.attachment === undefined
      : value.project === true && isDigest(value.grant) && typeof value.attachment === "string" && !!value.attachment);
}

export function isCatalogState(value: unknown, revisions: unknown[] = []): value is CatalogState {
  if (!object(value) || !Array.isArray(value.versions) || !object(value.active)) return false;
  if (value.attachments !== undefined && (!Array.isArray(value.attachments) || !value.attachments.every(isDigest))) return false;
  const versions = new Set<string>();
  for (const pin of value.versions) {
    if (!isPin(pin)) return false;
    versions.add(identity(pin.name, token(pin)));
  }
  function known(table: unknown) {
    return object(table) && Object.entries(table).every(([name, version]) =>
      typeof version === "string" && versions.has(identity(name, version)));
  }
  return versions.size === value.versions.length && known(value.active) && revisions.every(known);
}

function identity(name: string, version: string) {
  return JSON.stringify([name, version]);
}

// 未指定版本的清单绑定按原绑定选版，普通模块则固定为 local。
function declaredVersion(spec: unknown) {
  return object(spec) ? spec.version ?? (hasManifest(spec) ? undefined : "local") : "local";
}

// manifest 指使用方清单。只解析受信别名下点名的公开动作，不求值整棵依赖树。
async function manifestAction(host: string, spec: Record<string, unknown>, frozen?: string) {
  const { manifest, alias, action, version = frozen } = spec;
  if (typeof manifest !== "string" || !manifest.trim() || typeof alias !== "string" || !alias.trim()
    || typeof action !== "string" || !action.trim() || (version !== undefined && (typeof version !== "string" || !version.trim()))
    || Object.keys(spec).some(key => !["manifest", "alias", "action", "version"].includes(key))) {
    throw new Error("受信动作需要 manifest、alias、action 和可选的 version");
  }
  const owner = resolve(dirname(host), manifest);
  const { refs } = await readDependencies(owner);
  const source = Object.hasOwn(refs, alias) ? refs[alias] : undefined;
  if (!source) throw new Error(owner + "：未声明项目依赖 " + alias);
  const { file, pin, origin, doc, packageVersion } = await selectDependency(owner, alias, source, version);
  if (!pin) return { owner, alias, action, source, provider: await readHostedActions(file, doc), packageVersion };
  const actions = pin.exports.actions;
  if (!actions || !Object.hasOwn(actions, action)) throw new Error(alias + "." + action + "：公开动作不匹配");
  const entry = actions[action];
  const { description, example, examples, help, ...binding } = object(entry) ? entry : { module: entry };
  return {
    file, entry: { ...binding, version: pin.version },
    origin: [frozenSource(origin), pin.name, action, binding.module],
  };
}

export async function openCatalog(
  path: string, init: unknown, aliases: unknown, saved?: { catalog: CatalogState; limits: Quotas },
) {
  if (aliases !== undefined && !object(aliases)) throw new Error("catalog 需要别名表");
  const available = new Map(Object.entries(aliases ?? {}));
  const initial = object(init) && object(init.plugins) ? init.plugins : {};
  const versions = new Map(saved?.catalog.versions.map(pin => [identity(pin.name, token(pin)), pin]));
  const active = new Map(Object.entries(saved?.catalog.active ?? {}));
  const loaded = new Map<string, Binding>();
  const copies = new Set<Copy>();
  const dynamic = new Map<string, Copy>();

  // 修订只在本目录内复用。授权表独立于完整环境，即使此刻恰好包含相同的动作。
  let current = saved && Object.freeze(saved.catalog.active);
  let scopes: WeakMap<readonly string[], Versions> | undefined;
  let registries: WeakMap<Versions, Registry> | undefined;
  function invalidate() {
    current = undefined;
    scopes = undefined;
    registries = undefined;
  }

  function freeze(allowed?: readonly string[]): Versions {
    if (!allowed) return current ??= Object.freeze(Object.fromEntries(active));
    scopes ??= new WeakMap();
    const prior = scopes.get(allowed);
    if (prior) return prior;
    const scoped = Object.freeze(Object.fromEntries(allowed.flatMap(name => {
      const version = active.get(name);
      return version === undefined ? [] : [[name, version]];
    })));
    scopes.set(allowed, scoped);
    return scoped;
  }

  async function close() {
    await Promise.all([...copies].map(copy => copy.remove()));
    copies.clear();
    dynamic.clear();
    loaded.clear();
    invalidate();
  }

  const limits = saved?.limits ?? (object(init) && "limits" in init ? readQuotas(init.limits, path + " limits", "limits") : {});
  type Check = (candidate: Binding) => void;
  async function load(name: string, spec: unknown, options: { expected?: Pin; register?: boolean; check?: Check } = {}) {
    const { expected, register, check } = options;
    checkName(name, path + " plugins");
    const target = hasManifest(spec)
      ? await manifestAction(path, manifestInput(spec, path + " 动作 " + name), expected?.project ? undefined : expected?.version)
      : { file: path, entry: spec, provider: undefined };
    if (target.provider) {
      if (expected && !expected.project) throw new Error(name + "：需要原发行项目");
      const copy = await mkdtempDisposable(join(tmpdir(), "jr-hosted-"));
      try {
        const prepared = await prepareHostedAction(copy.path, target, limits);
        const pin: Pin = { name, version: prepared.version, digest: prepared.fingerprint, project: true };
        const key = identity(name, token(pin));
        const prior = expected ?? versions.get(key);
        if (prior && (!prior.project || prior.digest !== pin.digest || prior.version !== pin.version)) {
          throw new Error(name + "：项目来源或实现摘要不符");
        }
        const known = loaded.get(key);
        const binding = known ?? await prepared.activate();
        check?.(binding);
        if (known) return { pin, known: true };
        loaded.set(key, binding);
        copies.add(copy);
        return { pin, known: false };
      } finally {
        if (!copies.has(copy)) await copy.remove();
      }
    }
    if (expected?.project || register && (!object(spec) || typeof spec.version !== "string")) {
      throw new Error(name + "：需要带版本的受信模块或发行项目");
    }
    let fingerprint = "";
    const binding = await loadBinding(target.file, name, target.entry, limits, async (_, file, options) => {
      const version = options.version;
      const content = hash("sha256", await readFile(file));
      // 保持原有模块的快照兼容；项目还要冻结来源与公开入口。
      fingerprint = digest("origin" in target ? [content, options, target.origin] : [content, options]);
      const prior = expected ?? versions.get(identity(name, version));
      if (prior && (prior.project || version !== prior.version || fingerprint !== prior.digest)) {
        throw new Error(name + "@" + version + "：受信模块或描述摘要不符，需要独立版本");
      }
      return fingerprint;
    });
    const key = identity(name, binding.version);
    const known = loaded.has(key);
    check?.(binding);
    if (!known) loaded.set(key, binding);
    return { pin: { name, version: binding.version, digest: fingerprint }, known };
  }

  function activate({ pin, known }: { pin: Pin; known: boolean }) {
    const id = token(pin);
    if (known && active.get(pin.name) === id) return false;
    versions.set(identity(pin.name, id), pin);
    active.set(pin.name, id);
    invalidate();
    return true;
  }

  try {
    if (saved) {
      // 只索引受信配置。上一个模块求值后，文件、锁或依赖可能已变，不能沿用先前的摘要。
      let index: Map<unknown, { spec: unknown; order: number }[]> | undefined;
      function* candidates(pin: Pin) {
        if (Object.hasOwn(initial, pin.name)) {
          const first = initial[pin.name];
          if ((declaredVersion(first) ?? pin.version) === pin.version) yield first;
        }
        index ??= Map.groupBy(Array.from(available.values(), (spec, order) => ({ spec, order })),
          item => declaredVersion(item.spec));
        // 按声明顺序合并指定版本和随绑定选版的候选，不提前加载。
        const flexible = index.get(undefined) ?? [];
        let i = 0;
        for (const { spec, order } of index.get(pin.version) ?? []) {
          while (i < flexible.length && flexible[i].order < order) yield flexible[i++].spec;
          yield spec;
        }
        while (i < flexible.length) yield flexible[i++].spec;
      }
      for (const pin of versions.values()) {
        if (pin.grant) continue;
        for (const spec of candidates(pin)) {
          if (spec === undefined || pin.project && !hasManifest(spec)) continue;
          try {
            await load(pin.name, spec, { expected: pin });
            break;
          } catch {
            // 仅跳过本候选。没有匹配项时保留原绑定，其他受信版本可以独立工作。
          }
        }
      }
    } else {
      if (!object(init) || init.plugins !== undefined && !object(init.plugins)) throw new Error("init.plugins 需要具名动作表");
      for (const key of Object.keys(init)) {
        if (key !== "plugins" && key !== "limits") throw new Error("init 不支持字段 " + key);
      }
      for (const [name, spec] of Object.entries(initial)) activate(await load(name, spec));
    }
  } catch (error) {
    await close();
    throw error;
  }

  function lookup(name: string, version: string) {
    return loaded.get(identity(name, version));
  }

  function bindings(frozen: Versions = freeze()): Registry {
    registries ??= new WeakMap();
    const prior = registries.get(frozen);
    if (prior) return prior;
    const registry = new Map<string, Binding>();
    for (const [name, version] of Object.entries(frozen)) {
      const binding = lookup(name, version);
      if (binding) registry.set(name, binding);
    }
    registries.set(frozen, registry);
    return registry;
  }

  // 待办会用刚恢复的父动作查找子动作，不能预先展开。
  function* attached(pending: References = []) {
    const seen = new Set<string>();
    for (const refs of [active, pending]) {
      for (const [name, version] of refs) {
        const key = identity(name, version);
        const pin = versions.get(key);
        if (!pin?.grant || seen.has(key)) continue;
        seen.add(key);
        yield pin;
      }
    }
  }

  return {
    limits, freeze, bindings, lookup, close, attached,
    active: {
      has: (name: string) => active.has(name),
      delete(name: string) {
        if (!active.delete(name)) return false;
        invalidate();
        return true;
      },
    },
    // 重跑是新工作。裁掉整张冻结表中失效的授权，避免回调替换实参时取到仅供旧单接续的实现。
    rerunVersions(frozen: Versions): Versions {
      if (frozen === current) return frozen;
      const entries = Object.entries(frozen);
      const allowed = entries.filter(([name, version]) =>
        active.has(name) && (active.get(name) === version || !versions.get(identity(name, version))?.grant));
      return allowed.length === entries.length ? frozen : Object.freeze(Object.fromEntries(allowed));
    },
    cached: (name: string, revision: string) => lookup(name, "project:" + revision),
    retain(grant: string, attachment: string, name: string, binding: Binding, copy?: Copy, restore = false) {
      const pin: Pin = { name, version: binding.version, digest: binding.revision!, project: true, grant, attachment };
      const key = identity(name, token(pin));
      if (copy) {
        copies.add(copy);
        dynamic.set(key, copy);
        loaded.set(key, binding);
      }
      if (!restore) activate({ pin, known: false });
    },
    async releaseUnused(saved: CatalogState["active"], pending: References) {
      // 只释放执行副本，不清历史 pin 和持久归档；临时清理失败留到关闭时重试。
      if (!dynamic.size) return;
      const retired = [...dynamic.keys()].filter(key => {
        const pin = versions.get(key)!;
        return active.get(pin.name) !== token(pin) && saved[pin.name] !== token(pin);
      });
      if (!retired.length) return;
      const live = new Set<string>();
      for (const [name, version] of pending) live.add(identity(name, version));
      const removing: Promise<void>[] = [];
      for (const key of retired) {
        if (live.has(key)) continue;
        const copy = dynamic.get(key)!;
        dynamic.delete(key);
        loaded.delete(key);
        removing.push(copy.remove().then(() => { copies.delete(copy); }, () => {}));
      }
      if (removing.length) registries = undefined;
      await Promise.all(removing);
    },
    publicVersion: (name: string, id: string) => versions.get(identity(name, id))?.version ?? id,
    snapshot(): CatalogState {
      return { versions: [...versions.values()], active: freeze() };
    },
    async register(name: string, alias: string, check?: Check) {
      const spec = available.get(alias);
      if (!object(spec)) throw new Error("需要受信 catalog 别名");
      return activate(await load(name, spec, { register: true, check }));
    },
    inspect() {
      return Array.from(versions, ([key, pin]) => ({
        name: pin.name, version: pin.version, active: active.get(pin.name) === token(pin),
        available: loaded.has(key),
      }));
    },
  };
}
