import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { digest } from "./bindings.ts";
import { loadConfig } from "./config.ts";
import { object, type Binding, type Quotas } from "./model.ts";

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

export async function openCatalog(
  path: string, init: unknown, aliases: unknown, saved?: { catalog: CatalogState; limits: Quotas },
) {
  if (aliases !== undefined && !object(aliases)) throw new Error("catalog 需要别名表");
  const available = new Map(Object.entries(aliases ?? {}));
  const initial = object(init) && object(init.plugins) ? init.plugins : {};
  const versions: Pin[] = saved?.catalog.versions ?? [];
  const active = new Map(Object.entries(saved?.catalog.active ?? {}));
  const loaded = new Map<string, Binding>();

  async function load(config: unknown, expected?: Pin) {
    const pins: Pin[] = [];
    const result = await loadConfig(path, config, async (name, file, options) => {
      const version = options.version;
      const fingerprint = digest([hash("sha256", await readFile(file)), options]);
      const prior = expected ?? versions.find(p => p.name === name && p.version === version);
      if (prior && (version !== prior.version || fingerprint !== prior.digest)) {
        throw new Error(name + "@" + version + "：受信模块或描述摘要不符，需要独立版本");
      }
      pins.push({ name, version, digest: fingerprint });
      return fingerprint;
    });
    for (const [name, binding] of result.registry) loaded.set(identity(name, binding.version), binding);
    return { pins, limits: result.limits ?? {} };
  }

  let limits: Quotas;
  if (!saved) {
    if (!object(init)) throw new Error("冷启动需要 init.plugins");
    const cold = await load(init);
    limits = cold.limits;
    for (const pin of cold.pins) {
      versions.push(pin);
      active.set(pin.name, pin.version);
    }
  } else {
    limits = saved.limits;
    for (const pin of versions) {
      const candidates = [Object.hasOwn(initial, pin.name) ? initial[pin.name] : undefined, ...available.values()];
      for (const spec of candidates) {
        if ((object(spec) ? spec.version ?? "local" : "local") !== pin.version || spec === undefined) continue;
        try {
          await load({ plugins: { [pin.name]: spec }, limits }, pin);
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
      const { pins: [pin] } = await load({ plugins: { [name]: spec }, limits });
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
