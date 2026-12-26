import { dirname, isAbsolute, join, sep } from "node:path";
import { isInlineCommand } from "@just-run/contracts/commands";
import { object, type Json } from "@just-run/contracts";
import { dataFiles } from "./data.ts";
import { createExpansion } from "./expansion.ts";

type ManifestSite = "root" | "exports" | "entries" | "declaration" | "commands" | "command" | "value"
  | "metadata" | "schema" | "callbacks" | "contract" | "path" | "types" | "settings";

// 具名表先按名字取声明，再解释字段。名为 help 或 schema 的命令仍然可以复用。
function manifestChild(site: ManifestSite, key: string | number): ManifestSite | undefined {
  if (typeof key === "number") return "value";
  switch (site) {
    case "root":
      if (key === "exports") return "exports";
      if (key === "settings") return "settings";
      if (["plugins", "commands", "buildRuntime", "buildWorkers"].includes(key)) return "entries";
      if (["name", "version", "description", "runtime", "defaultCli", "defaultAction"].includes(key)) return "metadata";
      if (key === "limits") return "value";
      return;
    case "settings":
      // fields 里的 Schema、默认值与来源都是数据，不解释其中的 $ref 或 $merge。
      return key === "schema" ? "schema" : undefined;
    case "exports":
      if (key === "actions") return "entries";
      if (key === "cli") return "commands";
      return;
    case "entries":
      return "declaration";
    case "callbacks":
      return "contract";
    case "contract":
      return key === "schema" || key === "resultSchema" ? "schema" : undefined;
    case "types":
      return key === "file" ? "path" : undefined;
    case "schema":
    case "metadata":
    case "path":
      return;
    case "commands":
      return "command";
    case "value":
      return "value";
    case "command":
      if (key !== "module" && key !== "native" && isInlineCommand(key)) return "command";
      break;
    case "declaration":
      break;
  }
  if (key === "commands") return "commands";
  if (key === "options") return "entries";
  if (key === "callbacks") return "callbacks";
  if (key === "schema" || key === "resultSchema") return "schema";
  if (key === "declaration") return "types";
  if (key === "module" || key === "start") return "path";
  if (key === "call") return "declaration";
  if (["help", "example", "examples", "description", "default"].includes(key)) return;
  return "value";
}

function manifestString(value: string, site: ManifestSite, from: string) {
  if (site !== "root" && site !== "value" && value.startsWith("$/")) return { ref: "#" + value.slice(1) };
  // 只认整值，不在说明文字中替换引用。相邻项目、模块导出和别名#cli 仍各归原入口。
  const hash = value.indexOf("#");
  if (hash > 0 && !/\s/.test(value.slice(hash))) {
    const path = value.slice(0, hash);
    const data = /\.(json|ya?ml)$/i.test(path);
    // 命令别名也可以带文件扩展名。非指针片段留给挂载入口，不读同名文件。
    if (data && (site === "command" || site === "commands") && value[hash + 1] && value[hash + 1] !== "/") return value;
    if ((/^\.\.?[\\/]/.test(path) || !/\s/.test(path))
      && (data || (value[hash + 1] === "/" && /[\\/:]/.test(path)))) return { ref: value };
  }
  if ((site === "callbacks" || site === "contract") && /\.(json|ya?ml)$/i.test(value)) return { ref: value };
  // 片段中的路径由声明它的文件定位，交给已有加载器时统一相对项目清单。
  if (from && !value.startsWith("$") && !isAbsolute(value) && !/^\w+:/.test(value)
    && (site === "path" || site === "schema" || ((site === "command" || site === "declaration")
      && /\.(?:[cm]?[jt]s|ya?ml)(?:#[^#]+)?$/i.test(value)))) {
    const path = join(dirname(from), value).split(sep).join("/");
    return path.startsWith("../") ? path : "./" + path;
  }
  return value;
}

function manifestExpansion(doc: Record<string, Json>, file?: string, references?: Map<string, Set<string>>) {
  return createExpansion<ManifestSite>(doc, {
    label: "清单",
    descend: manifestChild,
    deferMerge: site => site === "commands",
    string: manifestString,
    references,
    load: file ? dataFiles(file, doc) : undefined,
    // Schema 只解析整值字符串；对象本身即使只有一个 $ref 也归 JSON Schema。
    opaque: site => site === "schema",
  });
}

// 资源片段与完整清单共用根引用、合并和文件定位；不按动作检查未使用的 defs。
export function resourceFragment(doc: Json, file: string, version?: string) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const { defs, ...manifest } = doc;
  const { read, collect } = manifestExpansion(doc, file);
  function selected(field: string) {
    const result = collect(read(manifest, "", "root", field));
    if (!object(result)) throw new Error("项目清单顶层必须是对象");
    return result;
  }
  const fragment = selected("resources");
  // 只有准备动作使用版本。两次点查共用同一份输入缓存和展开预算。
  if (object(fragment.resources)) {
    if (version !== undefined) fragment.version = version;
    else Object.assign(fragment, selected("version"));
  }
  return fragment;
}

export function commandFragment(doc: Json, pointer: string, file?: string) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  if (!pointer.startsWith("#/defs/")) throw new Error("内部命令需要 #/defs/ 指针");
  const { read, collect } = manifestExpansion(doc, file);
  return collect(read({ $ref: pointer }, pointer, "command"));
}

function expand(doc: Json, file?: string, files?: Map<string, Set<string>>): Json {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const { defs, ...manifest } = doc;
  const { read, collect, checkUnused } = manifestExpansion(doc, file, files);
  const result = collect(read(manifest, "", "root"));
  checkUnused("declaration");
  return result;
}

export function expandManifest(doc: Json, file?: string): Json {
  return expand(doc, file);
}

export function manifestReferences(doc: Json, file: string) {
  const files = new Map<string, Set<string>>();
  const value = expand(doc, file, files);
  if (!object(value)) throw new Error("项目清单顶层必须是对象");
  return { value, files };
}

export default (doc: Json) => expandManifest(doc);
