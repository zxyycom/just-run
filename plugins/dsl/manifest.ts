import { dirname, isAbsolute, join, sep } from "node:path";
import type { Json } from "@just-run/contracts";
import { dataFiles } from "./data.ts";
import { createExpansion, type Fields } from "./expansion.ts";

type ManifestSite = "root" | "exports" | "entries" | "declaration" | "cli" | "cliEntry" | "commands" | "command" | "value"
  | "metadata" | "schema" | "callbacks" | "contract" | "path" | "types" | "settings" | "actions" | "action" | "plugins" | "plugin";

function isCommandTable(site: ManifestSite) {
  return site === "cli" || site === "commands";
}

// 具名表先按名字取声明，再解释字段。名为 help 或 schema 的命令仍然可以复用。
function manifestChild(site: ManifestSite, key: string | number, fields?: Fields): ManifestSite | undefined {
  if (typeof key === "number") return "value";
  switch (site) {
    case "root":
      if (key === "exports") return "exports";
      if (key === "settings") return "settings";
      if (key === "plugins") return "plugins";
      if (["commands", "buildRuntime", "buildWorkers"].includes(key)) return "entries";
      if (["name", "version", "description", "runtime", "defaultCli", "defaultAction"].includes(key)) return "metadata";
      if (key === "limits") return "value";
      return;
    case "settings":
      // fields 里的 Schema、默认值与来源都是数据，不解释其中的 $ref 或 $merge。
      return key === "schema" ? "schema" : undefined;
    case "exports":
      if (key === "actions") return "actions";
      if (key === "cli") return "cli";
      return;
    case "actions":
      return "action";
    case "plugins":
      return "plugin";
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
    case "cli":
      // 只有单个根命令名可以声明脚本。子命令中 module、native 都可以是命令名。
      return /\s/.test(key.trim()) ? "command" : "cliEntry";
    case "commands":
      return "command";
    case "value":
      return "value";
    case "cliEntry":
    case "command":
      if (site === "cliEntry" && (fields?.has("module") || fields?.has("native"))) {
        if (key === "module") return "path";
        if (key === "native" || key === "output") return "value";
        if (key === "args" && fields.has("native")) return "declaration";
        return;
      }
      if (["help", "examples", "example", "description"].includes(key)) return;
      if (["aliases", "alias", "exclusive", "output", "argv", "stopAtPositional"].includes(key)) return "value";
      if (key === "options") return "entries";
      if (key === "commands") return "commands";
      if (key === "call") return "declaration";
      // 只有省略 commands 且没有默认调用的组，才把其余键当作内联命令名。
      return fields?.has("commands") || fields?.has("call") ? undefined : "command";
    case "plugin":
    case "action":
    case "declaration":
      break;
  }
  if (key === "callbacks") return "callbacks";
  if (key === "schema" || key === "resultSchema") return "schema";
  if (key === "declaration") return "types";
  if (key === "module") return "path";
  if (site !== "declaration") {
    // 只解释约定的绑定字段。uses 下的键是额度名，不是另一层动作字段。
    if (site === "plugin" && ["package", "optional", "release", "project", "source", "dev"].includes(key)) return "value";
    if (["version", "readOnly", "hosted", "slots", "opaque", "uses", "native", "args"].includes(key)) return "value";
    return;
  }
  if (key === "commands") return "commands";
  if (key === "options") return "entries";
  if (key === "start") return "path";
  if (key === "call") return "declaration";
  if (["help", "example", "examples", "description", "default"].includes(key)) return;
  return "value";
}

function manifestString(value: string, site: ManifestSite, from: string) {
  if (site !== "root" && site !== "value" && value.startsWith("$/")) return { ref: "#" + value.slice(1) };
  // 只认整值，不在说明文字中替换引用。相邻项目、模块导出和别名#cli 仍各归原入口。
  const command = site === "cliEntry" || site === "command";
  const hash = value.indexOf("#");
  if (hash > 0 && !/\s/.test(value.slice(hash))) {
    const path = value.slice(0, hash);
    const data = /\.(json|ya?ml)$/i.test(path);
    // 命令别名也可以带文件扩展名。非指针片段留给挂载入口，不读同名文件。
    if (data && (command || isCommandTable(site)) && value[hash + 1] && value[hash + 1] !== "/") return value;
    if ((/^\.\.?[\\/]/.test(path) || !/\s/.test(path))
      && (data || (value[hash + 1] === "/" && /[\\/:]/.test(path)))) return { ref: value };
  }
  // 排除数据指针后，挂载的别名和目标名即使带扩展名也不是片段旁的文件。
  if (command && hash > 0 && (value.startsWith("#cli/", hash) || value.startsWith("#/defs/", hash))) return value;
  if ((site === "callbacks" || site === "contract") && /\.(json|ya?ml)$/i.test(value)) return { ref: value };
  // 片段中的路径由声明它的文件定位，交给已有加载器时统一相对项目清单。
  if (from && !value.startsWith("$") && !isAbsolute(value) && !/^\w+:/.test(value)
    && (site === "path" || site === "schema" || ((command || site === "declaration" || site === "plugin" || site === "action")
      && /\.(?:[cm]?[jt]s|ya?ml)(?:#[^#]+)?$/i.test(value)))) {
    const path = join(dirname(from), value).split(sep).join("/");
    return path.startsWith("../") ? path : "./" + path;
  }
  return value;
}

export type ManifestTrace = {
  references?: Map<string, Set<string>>;
  onRead?: (path: string) => void;
};

export function manifestExpansion(doc: Record<string, Json>, file?: string, trace?: ManifestTrace) {
  return createExpansion<ManifestSite>(doc, {
    label: "清单",
    descend: manifestChild,
    needsSiblings: site => site === "cliEntry" || site === "command",
    deferMerge: isCommandTable,
    string: manifestString,
    references: trace?.references,
    load: file ? dataFiles(file, doc, trace?.onRead) : undefined,
    // Schema 只解析整值字符串；对象本身即使只有一个 $ref 也归 JSON Schema。
    opaque: site => site === "schema",
  });
}
