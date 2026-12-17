import { isInlineCommand } from "../cli/tree.ts";
import { object, type Json } from "../../src/model.ts";
import { createExpansion } from "./expansion.ts";

type ManifestSite = "root" | "exports" | "entries" | "declaration" | "commands" | "command" | "value";

// 具名表先按名字取声明，再解释字段。名为 help 或 schema 的命令仍然可以复用。
function manifestChild(site: ManifestSite, key: string | number): ManifestSite | undefined {
  if (typeof key === "number") return "value";
  switch (site) {
    case "root":
      if (key === "exports") return "exports";
      if (["plugins", "devPlugins", "commands", "buildRuntime", "buildWorkers"].includes(key)) return "entries";
      if (key === "limits") return "value";
      return;
    case "exports":
      if (key === "actions") return "entries";
      if (key === "cli") return "commands";
      return;
    case "entries":
      return "declaration";
    case "commands":
      return "command";
    case "command":
    case "declaration":
      if (key === "commands") return "commands";
      if (key === "options" || key === "callbacks") return "entries";
      if (key === "call" || key === "command" || key === "action") return "declaration";
      break;
  }
  // 内联子命令可以与动作或选项的字面字段同名。
  if (site === "command" && key !== "module" && key !== "native" && isInlineCommand(key)) return "command";
  if (["schema", "resultSchema", "help", "example", "examples", "description", "default"].includes(key)) return;
  return "value";
}

function manifestExpansion(doc: Record<string, Json>) {
  return createExpansion<ManifestSite>(doc, {
    label: "清单",
    descend: manifestChild,
    deferMerge: site => site === "commands",
    shorthand: site => site !== "root" && site !== "value",
  });
}

// 只在依赖已选定的原文中取已有声明，指针不参与文件路径解析。
export function commandFragment(doc: Json, pointer: string) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  if (!pointer.startsWith("#/defs/")) throw new Error("内部命令需要 #/defs/ 指针");
  const { read, collect } = manifestExpansion(doc);
  return collect(read({ $ref: pointer }, pointer, "command"));
}

export function expandManifest(doc: Json): Json {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const { defs, ...manifest } = doc;
  const { read, collect, checkUnused } = manifestExpansion(doc);
  const result = collect(read(manifest, "", "root"));
  checkUnused("declaration");
  return result;
}

export default expandManifest;
