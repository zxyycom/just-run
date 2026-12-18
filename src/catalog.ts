import { hash } from "node:crypto";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { digest } from "./bindings.ts";
import { checkName, loadBinding } from "./config.ts";
import { prepareProject } from "./hosted-project.ts";
import { selectProject } from "./install.ts";
import { readProjectDefinition } from "./manifest.ts";
import { object, type Binding, type Quotas } from "./model.ts";
import { readQuotas } from "./request.ts";

export { digest };

// 不保存模块路径或代码。恢复只从当前受信文件找候选，并在 import 前验证。
type Pin = { name: string; version: string; digest: string; project?: true };
export type CatalogState = { versions: Pin[]; active: Record<string, string> };

// 历史快照和发行绑定以公开版本查找；可重载的项目按实现查找。
function token(pin: Pin) {
  return pin.project ? "project:" + pin.digest : pin.version;
}

function isPin(value: unknown): value is Pin {
  return object(value) && typeof value.name === "string" && typeof value.version === "string"
    && typeof value.digest === "string" && /^[0-9a-f]{64}$/.test(value.digest)
    && (value.project === undefined || value.project === true);
}

export function isCatalogState(value: unknown): value is CatalogState {
  if (!object(value) || !Array.isArray(value.versions) || !object(value.active)) return false;
  const versions = new Set<string>();
  for (const pin of value.versions) {
    if (!isPin(pin)) return false;
    versions.add(identity(pin.name, token(pin)));
  }
  return versions.size === value.versions.length && Object.entries(value.active).every(([name, version]) =>
    typeof version === "string" && versions.has(identity(name, version)));
}

function identity(name: string, version: string) {
  return JSON.stringify([name, version]);
}

// project 指使用方清单。只解析受信别名下点名的公开动作，不求值整棵项目树。
async function projectAction(host: string, spec: Record<string, unknown>, frozen?: string) {
  const { project, alias, action, version = frozen } = spec;
  if (typeof project !== "string" || !project.trim() || typeof alias !== "string" || !alias.trim()
    || typeof action !== "string" || !action.trim() || (version !== undefined && (typeof version !== "string" || !version.trim()))
    || Object.keys(spec).some(key => !["project", "alias", "action", "version"].includes(key))) {
    throw new Error("受信项目需要 project、alias、action 和可选的 version");
  }
  const owner = resolve(dirname(host), project);
  const { refs } = await readProjectDefinition(owner);
  const source = Object.hasOwn(refs, alias) ? refs[alias] : undefined;
  if (!source) throw new Error(owner + "：未声明项目依赖 " + alias);
  const { file, pin, origin, doc, packageVersion } = await selectProject(owner, alias, source, version);
  if (!pin) return { owner, alias, action, source, provider: await readProjectDefinition(file, doc), packageVersion };
  const actions = pin.exports.actions;
  if (!actions || !Object.hasOwn(actions, action)) throw new Error(alias + "." + action + "：公开动作不匹配");
  const entry = actions[action];
  const { description, example, help, ...binding } = object(entry) ? entry : { module: entry };
  return {
    file, entry: { ...binding, version: pin.version },
    origin: [origin, pin.name, action, binding.module],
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
  const copies = new Set<Awaited<ReturnType<typeof mkdtempDisposable>>>();

  async function close() {
    await Promise.all([...copies].map(copy => copy.remove()));
    copies.clear();
  }

  const limits = saved?.limits ?? (object(init) && "limits" in init ? readQuotas(init.limits, path + " limits", "limits") : {});
  type Check = (candidate: Binding) => void;
  async function load(name: string, spec: unknown, options: { expected?: Pin; register?: boolean; check?: Check } = {}) {
    const { expected, register, check } = options;
    checkName(name, path + " plugins");
    const target = object(spec) && "project" in spec
      ? await projectAction(path, spec, expected?.project ? undefined : expected?.version)
      : { file: path, entry: spec, provider: undefined };
    if (target.provider) {
      if (expected && !expected.project) throw new Error(name + "：需要原发行项目");
      const copy = await mkdtempDisposable(join(tmpdir(), "jr-hosted-"));
      try {
        const project = await prepareProject(copy.path, target, limits);
        const pin: Pin = { name, version: project.version, digest: project.fingerprint, project: true };
        const key = identity(name, token(pin));
        const prior = expected ?? versions.get(key);
        if (prior && (!prior.project || prior.digest !== pin.digest || prior.version !== pin.version)) {
          throw new Error(name + "：项目来源或实现摘要不符");
        }
        const known = loaded.get(key);
        const binding = known ?? await project.activate(pin.digest);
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
    loaded.set(key, binding);
    return { pin: { name, version: binding.version, digest: fingerprint }, known };
  }

  function activate({ pin, known }: Awaited<ReturnType<typeof load>>) {
    const id = token(pin);
    if (known && active.get(pin.name) === id) return false;
    versions.set(identity(pin.name, id), pin);
    active.set(pin.name, id);
    return true;
  }

  try {
    if (saved) {
      for (const pin of versions.values()) {
        const candidates = [Object.hasOwn(initial, pin.name) ? initial[pin.name] : undefined, ...available.values()];
        for (const spec of candidates) {
          const version = object(spec) ? spec.version ?? ("project" in spec ? pin.version : "local") : "local";
          if (version !== pin.version || spec === undefined || pin.project && !(object(spec) && "project" in spec)) continue;
          try {
            await load(pin.name, spec, { expected: pin });
            break;
          } catch {
            // 仅跳过本候选。没有匹配项时保留原绑定，其他受信版本可以独立工作。
          }
        }
      }
    } else {
      if (!object(init) || !Object.keys(initial).length) throw new Error("冷启动需要 init.plugins");
      for (const key of Object.keys(init)) {
        if (key !== "plugins" && key !== "limits") throw new Error("init 不支持字段 " + key);
      }
      for (const [name, spec] of Object.entries(initial)) activate(await load(name, spec));
    }
  } catch (error) {
    await close();
    throw error;
  }

  function bindings(frozen?: Record<string, string>) {
    const registry = new Map<string, Binding>();
    for (const [name, version] of frozen ? Object.entries(frozen) : active) {
      const binding = loaded.get(identity(name, version));
      if (binding) registry.set(name, binding);
    }
    return registry;
  }

  return {
    limits, active, bindings, close,
    publicVersion: (name: string, id: string) => versions.get(identity(name, id))?.version ?? id,
    snapshot: (): CatalogState => ({ versions: [...versions.values()], active: Object.fromEntries(active) }),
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
