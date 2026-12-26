import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bindModule } from "@just-run/actions/bind";
import { moduleParts, checkName, object, readQuotas, type Binding, type Quotas, type Registry } from "@just-run/contracts";

function checkFields(value: unknown, location: string, names: string[]): asserts value is Record<string, unknown> {
  if (!object(value)) throw new Error(location + "：需要对象");
  for (const key of Object.keys(value)) {
    if (!names.includes(key)) throw new Error(location + "：本地配置不支持字段 " + key);
  }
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
  return bindModule(namespace, { path, member }, location, options);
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
  const { bindingOptions } = await import("@just-run/actions/read");
  const options = bindingOptions(spec, base, location, limits);
  return loadModule(spec.module, base, location, options, verify, name);
}

export async function loadConfig(
  path: string, document?: unknown,
  verify?: Verify,
): Promise<{ registry: Registry; limits?: Quotas }> {
  let config = document;
  if (config === undefined) {
    const { readDocument } = await import("@just-run/dsl/document");
    config = await readDocument(path);
  }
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
