import { readFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readData } from "../plugins/dsl/data.ts";
import { expandManifest } from "../plugins/dsl/index.ts";
import { schema as readSchema } from "../plugins/schema/index.ts";
import { checkSlot } from "./bindings.ts";
import { isStringArray, object, type Binding, type Contract, type Json, type Plugin, type Quotas, type Registry } from "./model.ts";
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

export { expandManifest };

export async function readManifest(file: string, raw?: Json): Promise<Json> {
  const doc = raw === undefined ? await readDocument(file) : raw;
  try {
    return expandManifest(doc, file);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "清单格式错误";
    throw new Error("无法展开 " + file + "：" + reason, { cause: error });
  }
}

function checkFields(value: unknown, location: string, names: string[]): asserts value is Record<string, unknown> {
  if (!object(value)) throw new Error(location + "：需要对象");
  for (const key of Object.keys(value)) {
    if (!names.includes(key)) throw new Error(location + "：本地配置不支持字段 " + key);
  }
}

function loadContract(spec: Record<string, unknown>, base: string, at: string): Contract {
  function load(field: keyof Contract) {
    let value = spec[field];
    const location = at + "." + field;
    if (typeof value === "string") {
      try {
        value = readData(base, value);
      } catch (cause) {
        throw new Error(location + "：" + (cause instanceof Error ? cause.message : "Schema 读取失败"), { cause });
      }
    }
    return readSchema(value, location);
  }
  return { schema: load("schema"), resultSchema: load("resultSchema") };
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

export function checkName(name: string, location: string) {
  if (!name || name.trim() !== name || name.startsWith("$") || name === "ref" || name === "merge") {
    throw new Error(location + "：实例名不能留空、带首尾空白、以 $ 开头或使用保留名 ref、merge");
  }
}

export function text(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(at + "：需要非空字符串");
  return value;
}

export type EntryExample = string | Record<string, unknown>;

export function entryExample(value: unknown, at: string): EntryExample | undefined {
  if (value === undefined || object(value)) return value;
  if (typeof value === "string" && value.trim()) return value;
  throw new Error(at + "：需要非空字符串或对象");
}

export function entryInfo(spec: Record<string, unknown>, project: Record<string, unknown>, at: string) {
  const description = spec.description ?? project.description;
  const example = spec.example === undefined ? project.example : spec.example;
  return {
    description: description === undefined ? "" : text(description, at + ".description"),
    example: entryExample(example, at + ".example"),
    help: spec.help === undefined || spec.help === "" ? undefined : text(spec.help, at + ".help"),
  };
}

export function moduleParts(module: string, location: string) {
  const [path, member, extra] = module.split("#");
  if (!path.trim() || member?.trim() === "" || extra !== undefined) {
    throw new Error(location + "：需要 模块路径 或 模块路径#导出名");
  }
  return { path, member };
}

export function inputPaths(value: unknown, at: string) {
  if (!isStringArray(value)) throw new Error(at + "：需要 JSON Pointer 字符串数组");
  for (const path of value) checkSlot(path, at);
  return value;
}

export async function bindingOptions(
  spec: Record<string, unknown>, base: string, location: string, limits?: Quotas, fallback = "local",
): Promise<Omit<Binding, "plugin">> {
  const { version = fallback, readOnly } = spec;
  if (typeof version !== "string" || !version.trim()) throw new Error(location + ".version：需要非空字符串");
  if (readOnly !== undefined && typeof readOnly !== "boolean") throw new Error(location + ".readOnly：需要布尔值");
  const slots = spec.slots === undefined ? undefined : inputPaths(spec.slots, location + ".slots");
  const opaque = spec.opaque === undefined ? undefined : inputPaths(spec.opaque, location + ".opaque");
  const uses = "uses" in spec ? readQuotas(spec.uses, location + ".uses", "uses") : undefined;
  for (const key of Object.keys(uses ?? {})) {
    if (!limits || !Object.hasOwn(limits, key)) {
      throw new Error(location + ".uses：共享 limits 未定义额度 " + key);
    }
  }
  const options = { version, readOnly, slots, opaque, ...loadContract(spec, base, location), uses };
  if (spec.callbacks === undefined) return options;
  if (!object(spec.callbacks)) throw new Error(location + ".callbacks：需要以 JSON Pointer 为键的对象");
  const callbacks: NonNullable<Binding["callbacks"]> = {};
  for (const [pointer, contract] of Object.entries(spec.callbacks)) {
    const at = location + ".callbacks " + pointer;
    checkSlot(pointer, location + ".callbacks");
    checkFields(contract, at, ["schema", "resultSchema"]);
    callbacks[pointer] = loadContract(contract, base, at);
  }
  return { ...options, callbacks };
}

type Verify = (name: string, file: string, options: Omit<Binding, "plugin">) => Promise<string>;

export async function loadModule(
  module: string | ReturnType<typeof moduleParts>, base: string, location: string,
  options: Omit<Binding, "plugin">, verify?: Verify, name = "",
): Promise<Binding> {
  const { path, member = "default" } = typeof module === "string" ? moduleParts(module, location) : module;
  const file = resolve(base, path);
  const url = pathToFileURL(file);
  if (verify) {
    // 同一文件的不同导出不是同一个冻结绑定。
    const identity = member === "default" ? options : { ...options, member };
    url.searchParams.set("revision", await verify(name, file, identity));
  }
  const namespace: unknown = await import(url.href).catch((error: unknown) => {
    throw new Error(location + "：无法加载插件 " + path + "，请检查模块路径、语法及依赖", { cause: error });
  });
  let plugin = namespace;
  if (member !== "default") {
    if (!object(namespace) || typeof namespace[member] !== "function") {
      throw new Error(location + "：" + path + " 未导出函数 " + member);
    }
    plugin = { default: namespace[member] };
  }
  checkPlugin(plugin, location + " " + path);
  return { plugin, ...options };
}

export async function loadRegistry(path: string): Promise<Registry> {
  const { registry, limits } = await loadConfig(path);
  if (limits) throw new Error(path + "：请使用 loadConfig 保留共享额度 limits");
  return registry;
}

// 本地配置和受信宿主共用单个绑定的校验；宿主在 import 前核实版本和内容。
export async function loadBinding(
  path: string, name: string, entry: unknown, limits?: Quotas, verify?: Verify,
): Promise<Binding> {
  const location = path + " plugins." + name;
  checkName(name, location);
  const spec = typeof entry === "string" ? { module: entry } : entry;
  checkFields(spec, location, ["module", "version", "readOnly", "slots", "opaque", "schema", "resultSchema", "uses", "callbacks"]);
  if (typeof spec.module !== "string" || !spec.module.trim()) throw new Error(location + ".module：需要模块路径");
  const base = dirname(resolve(path));
  const options = await bindingOptions(spec, base, location, limits);
  return loadModule(spec.module, base, location, options, verify, name);
}

export async function loadConfig(
  path: string, document?: unknown,
  verify?: Verify,
): Promise<{ registry: Registry; limits?: Quotas }> {
  const config = document === undefined ? await readDocument(path) : document;
  checkFields(config, path, ["plugins", "limits"]);
  const limits = "limits" in config ? readQuotas(config.limits, path + " limits", "limits") : undefined;
  if (!object(config.plugins) || !Object.keys(config.plugins).length) {
    throw new Error(path + "：plugins 需要至少一个具名实例");
  }
  const registry = new Map<string, Binding>();
  for (const [name, entry] of Object.entries(config.plugins)) {
    registry.set(name, await loadBinding(path, name, entry, limits, verify));
  }
  return { registry, limits };
}
