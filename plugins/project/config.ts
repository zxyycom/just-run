import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readData } from "@just-run/dsl/data";
import { expandManifest } from "@just-run/dsl";
import { schema } from "@just-run/contracts/schema";
import { asJson, checkPlugin, readBindingOptions } from "@just-run/contracts/bindings";
import { moduleParts, checkName, object, readQuotas, text, type Binding, type Json, type Quotas, type Registry } from "@just-run/contracts";
import { readDocument } from "@just-run/dsl/document";

export { expandManifest, moduleParts, readDocument };

export type CommandRuntime = { module: string; file?: string; start?: string; options?: Record<string, unknown> };

export function localModule(manifest: string, path: unknown, at: string) {
  if (typeof path !== "string" || !/\.[cm]?[jt]s$/i.test(path) || /^https?:/i.test(path)) {
    throw new Error(manifest + " " + at + "：需要本地 JS/TS 入口");
  }
  return resolve(dirname(manifest), path);
}

// 命令树直接使用该运行时，并随制品携带一份供下一轮构建。只有显式声明 start 才接管启动。
export function commandRuntime(manifest: string, key: string, value: unknown): CommandRuntime {
  const at = "buildRuntime." + key;
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec) || Object.keys(spec).some(field => !["module", "start", "options", "file"].includes(field))) {
    throw new Error(manifest + " " + at + "：需要运行时路径或含 module 和可选 file、start、options 的对象");
  }
  const module = localModule(manifest, spec.module, at + ".module");
  const start = spec.start === undefined ? undefined : localModule(manifest, spec.start, at + ".start");
  const file = spec.file;
  if (file !== undefined && typeof file !== "string") throw new Error(manifest + " " + at + ".file：需要制品文件名");
  if (spec.options === undefined) return { module, start, file };
  const location = manifest + " " + at + ".options";
  if (!start) throw new Error(location + "：仅在声明 start 时可用");
  const options = asJson(spec.options, location);
  if (!object(options)) throw new Error(location + "：需要 JSON 对象");
  return { module, start, file, options };
}

export async function readManifest(file: string, raw?: Json): Promise<Json> {
  const doc = raw === undefined ? await readDocument(file) : raw;
  try {
    const expanded = expandManifest(doc, file);
    if (object(expanded)) exampleFields(expanded, file);
    return expanded;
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

// 保留原字段供发行清单和锁使用；旧单数即使本身是数组，也只是一个输入。
export function exampleFields(spec: { example?: unknown; examples?: unknown }, at: string) {
  const example = spec.example === undefined ? undefined : asJson(spec.example, at + ".example");
  if (spec.examples === undefined) return { example };
  if (!Array.isArray(spec.examples)) throw new Error(at + ".examples：需要示例数组");
  return { example, examples: spec.examples.map((value, i) => asJson(value, at + ".examples[" + i + "]")) };
}

export function entryInfo(spec: Record<string, unknown>, project: Record<string, unknown>, at: string) {
  const description = spec.description ?? project.description;
  const fields = spec.example === undefined && spec.examples === undefined ? project : spec;
  return {
    description: description === undefined ? "" : text(description, at + ".description"),
    ...exampleFields(fields, at),
    help: spec.help === undefined || spec.help === "" ? undefined : text(spec.help, at + ".help"),
  };
}

export async function bindingOptions(
  spec: Record<string, unknown>, base: string, at: string, limits?: Quotas, fallback = "local",
): Promise<Omit<Binding, "plugin">> {
  return readBindingOptions(spec, {
    at, limits, fallback,
    readSchema(value, location) {
      if (typeof value === "string") {
        try {
          value = readData(base, value);
        } catch (cause) {
          throw new Error(location + "：" + (cause instanceof Error ? cause.message : "Schema 读取失败"), { cause });
        }
      }
      return schema(value, location);
    },
  });
}

type Verify = (name: string, file: string, options: Omit<Binding, "plugin">) => Promise<string>;

// 入口 URL 的查询参数不会被相对 import 继承。仅在重试期间标记本次入口
// 引出的相对文件；其他并发导入、包和内置模块仍走原来的解析和缓存。
async function retryModule(file: string, token: string): Promise<unknown> {
  const { registerHooks } = await import("node:module");
  const url = pathToFileURL(file);
  url.searchParams.set("retry", token);
  const graph = new Set([url.href]);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (!context.parentURL || !graph.has(context.parentURL) || !/^\.{1,2}\//.test(specifier)
        || !result.url.startsWith("file:")) return result;
      const child = new URL(result.url);
      child.searchParams.set("retry", token);
      graph.add(child.href);
      return { ...result, url: child.href };
    },
  });
  try {
    return await import(url.href);
  } finally {
    hook.deregister();
  }
}

export async function loadModule(
  module: string | ReturnType<typeof moduleParts>, base: string, location: string,
  options: Omit<Binding, "plugin">, verify?: Verify, name = "", retry?: string,
): Promise<Binding> {
  const { path, member = "default" } = typeof module === "string" ? moduleParts(module, location) : module;
  const file = resolve(base, path);
  const url = pathToFileURL(file);
  if (verify) {
    // 同一文件的不同导出不是同一个冻结绑定。
    const identity = member === "default" ? options : { ...options, member };
    url.searchParams.set("revision", await verify(name, file, identity));
  }
  const namespace: unknown = await (retry && !verify ? retryModule(file, retry) : import(url.href)).catch((error: unknown) => {
    // Node 24 会缓存 import 失败；物化惰性栈，避免保留旧环境的整条异步调用链。不输出栈。
    if (error instanceof Error) void error.stack;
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
