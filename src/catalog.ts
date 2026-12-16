import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { digest } from "./bindings.ts";
import { loadConfig, readDocument } from "./config.ts";
import { installedSource } from "./install.ts";
import { object, type Binding, type Quotas } from "./model.ts";
import { readQuotas } from "./request.ts";

export { digest };

// 不保存模块路径或代码。恢复只从当前受信文件找候选，并在 import 前验证。
type Pin = { name: string; version: string; digest: string };
export type CatalogState = { versions: Pin[]; active: Record<string, string> };

export function isCatalogState(value: unknown): value is CatalogState {
  if (!object(value) || !Array.isArray(value.versions) || !object(value.active)) return false;
  const versions = new Set<string>();
  for (const pin of value.versions) {
    if (!object(pin) || typeof pin.name !== "string" || typeof pin.version !== "string"
      || typeof pin.digest !== "string" || !/^[0-9a-f]{64}$/.test(pin.digest)) return false;
    versions.add(identity(pin.name, pin.version));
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
  const doc = await readDocument(owner);
  const ref = object(doc) && object(doc.plugins) && Object.hasOwn(doc.plugins, alias) ? doc.plugins[alias] : undefined;
  const source = object(ref) ? ref.module : ref;
  if (typeof source !== "string") throw new Error(owner + "：未声明项目依赖 " + alias);
  const file = await installedSource(owner, alias, source, version);
  if (!file) throw new Error(alias + "：托管只接受已安装的发行项目，请先发布并安装");
  const manifest = await readDocument(file);
  if (!object(manifest) || typeof manifest.version !== "string" || (version && manifest.version !== version)
    || !object(manifest.exports) || !object(manifest.exports.actions) || !Object.hasOwn(manifest.exports.actions, action)) {
    throw new Error(alias + "." + action + "：安装版本或公开动作不匹配");
  }
  const entry = manifest.exports.actions[action];
  const { description, example, help, ...binding } = object(entry) ? entry : { module: entry };
  return {
    file, entry: { ...binding, version: manifest.version },
    origin: [source, manifest.name, action, binding.module],
  };
}

export async function openCatalog(
  path: string, init: unknown, aliases: unknown, saved?: { catalog: CatalogState; limits: Quotas },
) {
  if (aliases !== undefined && !object(aliases)) throw new Error("catalog 需要别名表");
  const available = new Map(Object.entries(aliases ?? {}));
  const initial = object(init) && object(init.plugins) ? init.plugins : {};
  const versions: Pin[] = saved?.catalog.versions ?? [];
  const active = new Map(Object.entries(saved?.catalog.active ?? {}));
  const loaded = new Map<string, Binding>();

  let limits: Quotas;
  async function load(name: string, spec: unknown, expected?: Pin) {
    const target = object(spec) && "project" in spec
      ? await projectAction(path, spec, expected?.version)
      : { file: path, entry: spec };
    const config = { plugins: { [name]: target.entry }, limits };
    let fingerprint = "";
    const { registry } = await loadConfig(target.file, config, async (_, file, options) => {
      const version = options.version;
      const content = hash("sha256", await readFile(file));
      // 保持原有模块的快照兼容；项目还要冻结来源与公开入口。
      fingerprint = digest("origin" in target ? [content, options, target.origin] : [content, options]);
      const prior = expected ?? versions.find(p => p.name === name && p.version === version);
      if (prior && (version !== prior.version || fingerprint !== prior.digest)) {
        throw new Error(name + "@" + version + "：受信模块或描述摘要不符，需要独立版本");
      }
      return fingerprint;
    });
    const binding = registry.get(name)!;
    loaded.set(identity(name, binding.version), binding);
    return { name, version: binding.version, digest: fingerprint };
  }

  if (!saved) {
    if (!object(init) || !Object.keys(initial).length) throw new Error("冷启动需要 init.plugins");
    for (const key of Object.keys(init)) {
      if (key !== "plugins" && key !== "limits") throw new Error("init 不支持字段 " + key);
    }
    limits = "limits" in init ? readQuotas(init.limits, path + " limits", "limits") : {};
    for (const [name, spec] of Object.entries(initial)) {
      const pin = await load(name, spec);
      versions.push(pin);
      active.set(pin.name, pin.version);
    }
  } else {
    limits = saved.limits;
    for (const pin of versions) {
      const candidates = [Object.hasOwn(initial, pin.name) ? initial[pin.name] : undefined, ...available.values()];
      for (const spec of candidates) {
        const version = object(spec) ? spec.version ?? ("project" in spec ? pin.version : "local") : "local";
        if (version !== pin.version || spec === undefined) continue;
        try {
          await load(pin.name, spec, pin);
          break;
        } catch {
          // 仅跳过本候选。没有匹配项时保留原绑定，其他受信版本可以独立工作。
        }
      }
    }
  }

  function bindings(frozen = Object.fromEntries(active)) {
    const registry = new Map<string, Binding>();
    for (const [name, version] of Object.entries(frozen)) {
      const binding = loaded.get(identity(name, version));
      if (binding) registry.set(name, binding);
    }
    return registry;
  }

  return {
    limits, active, bindings,
    snapshot: (): CatalogState => ({ versions, active: Object.fromEntries(active) }),
    async register(name: string, alias: string) {
      const spec = available.get(alias);
      if (!object(spec) || typeof spec.version !== "string") throw new Error("需要带版本的受信 catalog 别名");
      const key = identity(name, spec.version);
      const wasLoaded = loaded.has(key);
      const pin = await load(name, spec);
      if (wasLoaded && active.get(name) === pin.version) return false;
      if (!versions.some(p => p.name === name && p.version === pin.version)) versions.push(pin);
      active.set(name, pin.version);
      return true;
    },
    inspect() {
      return versions.map(({ name, version }) => ({
        name, version, active: active.get(name) === version, available: loaded.has(identity(name, version)),
      }));
    },
  };
}
