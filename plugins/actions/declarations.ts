import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { checkName, moduleParts, object, readQuotas, text, type Json, type Quotas } from "@just-run/contracts";
import { readBindingOptions } from "@just-run/contracts/bindings";
import { checkSchemas, schema } from "@just-run/schema";
import { entryFields } from "@just-run/dsl";
import { readData } from "@just-run/dsl/data";
import { readDocument } from "@just-run/dsl/document";

function table(value: Json | undefined, at: string): Record<string, Json> {
  if (value === undefined) return {};
  if (!object(value)) throw new Error(at + "：需要具名对象");
  return value;
}

// 调用还要核对部署等约束。和声明一起选取，避免为同一次调用读到两版清单或片段。
export async function actionFields(path: string, raw?: Json, extra: readonly string[] = [], actions?: readonly string[]) {
  const file = resolve(path);
  const doc = raw === undefined ? await readDocument(file) : raw;
  const keys = ["name", "version", "plugins", ...extra];
  if (!actions || actions.includes("uses")) keys.push("limits");
  const fields = entryFields(doc, file, keys, ["actions"], { actions, plugins: "byName" });
  const exports = table(fields.exports, file + " exports");
  const declarations = {
    file,
    name: fields.name === undefined ? basename(dirname(file)) : text(fields.name, file + " name"),
    version: fields.version === undefined ? "local" : text(fields.version, file + " version"),
    limits: fields.limits === undefined ? undefined : readQuotas(fields.limits, file + " limits", "limits"),
    plugins: table(fields.plugins, file + " plugins"),
    actions: table(exports.actions, file + " exports.actions"),
  };
  return { declarations, fields };
}

export type ActionDeclarations = Awaited<ReturnType<typeof actionFields>>["declarations"];

export function bindingOptions(
  spec: Record<string, unknown>, base: string, at: string, limits?: Quotas, fallback = "local",
) {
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

export function isLocalModule(path: string) {
  return /\.[cm]?[jt]s$/i.test(path) && (isAbsolute(path) || !/^[a-z][\w+.-]*:/i.test(path));
}

// 点号也可以是名字的一部分。若前缀是外部依赖，不能在没有选源、核锁的情况下让同名动作接管。
function checkPrefixes({ file, plugins }: ActionDeclarations, name: string) {
  for (let i = name.indexOf("."); i !== -1; i = name.indexOf(".", i + 1)) {
    const alias = name.slice(0, i);
    if (!Object.hasOwn(plugins, alias)) continue;
    const spec = plugins[alias];
    const at = file + " plugins." + alias;
    const external = object(spec) && ("package" in spec || "release" in spec || "project" in spec || "source" in spec);
    if (!external && object(spec) && "native" in spec && !("module" in spec)) continue;
    const module = object(spec) ? spec.module : spec;
    if (!external && typeof module === "string" && isLocalModule(moduleParts(module, at).path)) continue;
    throw new Error(at + "：需要解析依赖才能确定动作 " + name);
  }
}

type ActionDefaults = { version: string; limits?: Quotas };

function declaredBinding(spec: Record<string, unknown>, base: string, at: string, { limits, version }: ActionDefaults) {
  if (spec.hosted !== undefined && typeof spec.hosted !== "boolean") throw new Error(at + ".hosted：需要布尔值");
  if ("native" in spec && "module" in spec) throw new Error(at + "：native 与 module 不能并用");
  const module = "native" in spec ? undefined : text(spec.module, at + ".module");
  return { module, options: bindingOptions(spec, base, at, limits, version) };
}

// 调用方已经选定来源、分组和名字。只解释这一条声明，契约编译由使用入口决定。
export function parseAction(source: ActionDeclarations, name: string, group: "plugins" | "exports.actions") {
  const { file, actions, plugins } = source;
  const at = file + " " + group + "." + name;
  checkName(name, at);
  const entries = group === "plugins" ? plugins : actions;
  if (!Object.hasOwn(entries, name)) throw new Error(at + "：缺少动作声明");
  const value = entries[name];
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec)) throw new Error(at + "：需要模块或入口声明");
  if (group === "plugins" && spec.dev !== undefined && typeof spec.dev !== "boolean") {
    throw new Error(at + ".dev：需要布尔值");
  }
  const { module, options } = declaredBinding(spec, dirname(file), at, source);
  return { name, at, module, spec, options };
}

type ReleaseActions = ActionDefaults & {
  exports: { actions?: Record<string, string | Record<string, unknown>> };
};

// 发布和安装已核对动作名、模块和制品摘要。只从该版的制品目录读取外置契约。
export function checkReleaseActions(release: ReleaseActions, directory: string) {
  const file = join(directory, "jr.yaml");
  for (const [name, spec] of Object.entries(release.exports.actions ?? {})) {
    if (typeof spec === "string") continue;
    const at = file + " exports.actions." + name;
    const { options } = declaredBinding(spec, directory, at, release);
    checkSchemas(options, at);
  }
}

export function selectAction(source: ActionDeclarations, name: string, publicOnly: boolean) {
  const { file, actions, plugins } = source;
  checkName(name, file);
  const exported = Object.hasOwn(actions, name);
  if (!exported && publicOnly) return;
  checkPrefixes(source, name);
  if (Object.hasOwn(plugins, name)) {
    if (exported) throw new Error(file + "：最终名称冲突 " + name);
  } else if (!exported) return;
  const action = parseAction(source, name, exported ? "exports.actions" : "plugins");
  checkSchemas(action.options, action.at);
  return action;
}
