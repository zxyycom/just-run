import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { object, type Binding, type Json, type Plugin, type Quotas, type Registry } from "./model.ts";
import { parseRequest, readQuotas } from "./request.ts";

export async function readDocument(path: string): Promise<Json> {
  const ext = extname(path).toLowerCase();
  if (ext !== ".json" && ext !== ".yaml" && ext !== ".yml") {
    throw new Error(path + "：请使用 .yaml、.yml 或 .json 文件");
  }
  try {
    return parseRequest(await readFile(path, "utf8"), ext === ".json" ? "json" : "yaml");
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : "格式错误";
    throw new Error("无法读取或解析 " + path + "：" + reason, { cause: error });
  }
}

function checkFields(value: unknown, location: string, names: string[]): asserts value is Record<string, unknown> {
  if (!object(value)) throw new Error(location + "：需要对象");
  for (const key of Object.keys(value)) {
    if (!names.includes(key)) throw new Error(location + "：本地配置不支持字段 " + key);
  }
}

async function loadSchema(value: unknown, base: string, location: string): Promise<Binding["schema"]> {
  if (typeof value === "string") {
    if (extname(value).toLowerCase() !== ".json") throw new Error(location + "：需要 .json 文件");
    value = await readDocument(resolve(base, value));
  }
  if (value === undefined || typeof value === "boolean" || object(value)) return value;
  throw new Error(location + "：Schema 必须是对象或布尔值");
}

function checkPlugin(value: unknown, location: string): asserts value is Plugin {
  if (!object(value) || typeof value.default !== "function") {
    throw new Error(location + "：插件必须默认导出函数");
  }
  for (const name of ["key", "resume", "cancel"]) {
    if (value[name] !== undefined && typeof value[name] !== "function") {
      throw new Error(location + "：插件的 " + name + " 必须是函数");
    }
  }
}

export async function loadRegistry(path: string): Promise<Registry> {
  const { registry, limits } = await loadConfig(path);
  if (limits) throw new Error(path + "：请使用 loadConfig 保留共享额度 limits");
  return registry;
}

// 本地直读与受信宿主共用同一套校验。宿主在 import 前核实版本和内容。
export async function loadConfig(
  path: string, document?: unknown,
  verify?: (name: string, file: string, options: Omit<Binding, "plugin">) => Promise<string>,
): Promise<{ registry: Registry; limits?: Quotas }> {
  const config = document === undefined ? await readDocument(path) : document;
  checkFields(config, path, ["plugins", "limits"]);
  const limits = "limits" in config ? readQuotas(config.limits, path + " limits", "limits") : undefined;
  if (!object(config.plugins) || !Object.keys(config.plugins).length) {
    throw new Error(path + "：plugins 需要至少一个具名实例");
  }
  const base = dirname(resolve(path));
  const registry = new Map<string, Binding>();
  for (const [name, entry] of Object.entries(config.plugins)) {
    const location = path + " plugins." + name;
    if (!name || name.trim() !== name || name.startsWith("$") || name === "ref" || name === "merge") {
      throw new Error(location + "：实例名不能留空、带首尾空白、以 $ 开头或使用保留名 ref、merge");
    }
    const spec = typeof entry === "string" ? { module: entry } : entry;
    checkFields(spec, location, ["module", "version", "readOnly", "slots", "schema", "resultSchema", "uses"]);
    const { module, version = "local", readOnly, slots } = spec;
    if (typeof module !== "string" || !module.trim()) throw new Error(location + ".module：需要模块路径");
    if (typeof version !== "string" || !version.trim()) throw new Error(location + ".version：需要非空字符串");
    if (readOnly !== undefined && typeof readOnly !== "boolean") throw new Error(location + ".readOnly：需要布尔值");
    if (slots !== undefined && (!Array.isArray(slots) || !slots.every(slot => typeof slot === "string"))) {
      throw new Error(location + ".slots：需要 JSON Pointer 字符串数组");
    }
    const uses = "uses" in spec ? readQuotas(spec.uses, location + ".uses", "uses") : undefined;
    for (const key of Object.keys(uses ?? {})) {
      if (!limits || !Object.hasOwn(limits, key)) {
        throw new Error(location + ".uses：共享 limits 未定义额度 " + key);
      }
    }
    const schema = await loadSchema(spec.schema, base, location + ".schema");
    const resultSchema = await loadSchema(spec.resultSchema, base, location + ".resultSchema");
    const options = { version, readOnly, slots, schema, resultSchema, uses };
    const file = resolve(base, module);
    const url = pathToFileURL(file);
    if (verify) url.searchParams.set("revision", await verify(name, file, options));
    const plugin: unknown = await import(url.href).catch((error: unknown) => {
      throw new Error(location + "：无法加载插件 " + module + "，请检查模块路径、语法及依赖", { cause: error });
    });
    checkPlugin(plugin, location);
    registry.set(name, { plugin, ...options });
  }
  return { registry, limits };
}
