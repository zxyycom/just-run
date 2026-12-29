import { object, type Json } from "@just-run/contracts/values";
import { parseRequest } from "./document.ts";
import type { Selection } from "./expansion.ts";
import { manifestExpansion, type ManifestTrace } from "./manifest.ts";

// defs 属于引用原文，不是根 $ref 或 $merge 的同级声明。
function manifestBody(doc: Record<string, Json>) {
  if (!Object.hasOwn(doc, "defs")) return doc;
  const body = Object.getOwnPropertyDescriptors(doc);
  delete body.defs;
  return Object.defineProperties({}, body);
}

type EntrySelection = { actions?: readonly string[]; plugins?: readonly string[] | "byName"; sources?: Record<string, string> };

function pick(keys: readonly string[]) {
  const selection = new Map<string, Selection | undefined>();
  for (const key of keys) selection.set(key, undefined);
  return selection;
}

function named(keys?: readonly string[] | "byName"): Selection {
  return { byName: keys === "byName" ? { byName: undefined } : keys && pick(keys) };
}

function selectManifest(doc: Json, file: string, entries?: EntrySelection) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const manifest = "$ref" in doc || "$merge" in doc ? manifestBody(doc) : doc;
  const { read, collect } = manifestExpansion(doc, file);
  return (fields: readonly string[], exports: readonly string[] = []) => {
    const selection = pick(fields);
    selection.delete("defs");
    if (entries && selection.has("commands")) selection.set("commands", named());
    if (entries && selection.has("plugins")) selection.set("plugins", named(entries.plugins));
    if (exports.length || selection.has("exports")) {
      const groups = new Map<string, Selection | undefined>();
      for (const key of exports) groups.set(key, entries && named(key === "actions" ? entries.actions : undefined));
      selection.set("exports", groups);
    }
    if (!selection.size) return {};
    const result = collect(read(manifest, "", "root", selection), entries?.sources);
    if (!object(result)) throw new Error("项目清单顶层必须是对象");
    return result;
  };
}

/**
 * 按 JR 清单语法选取顶层字段和导出种类。例如传 ["name"], ["actions"]，
 * 结果保留 name 和 exports.actions，缺少的字段不补值。file 是 doc 的来源路径。
 * 引用可取原文的任意位置；还要检查其他声明及未用定义时用 expandManifest。
 */
export function expandFields(
  doc: Json, file: string, fields: readonly string[], exports?: readonly string[],
): Record<string, Json> {
  return selectManifest(doc, file)(fields, exports);
}

// 枚举键不读取入口值。plugins 用 byName 时还可按键检查绑定格式，取到哪个字段才展开哪个。
export function entryFields(
  doc: Json, file: string, fields: readonly string[], groups: readonly string[], entries: EntrySelection = {},
) {
  return selectManifest(doc, file, entries)(fields, groups);
}

export function resourceFragment(doc: Json, file: string, version?: string) {
  const selected = selectManifest(doc, file);
  const fragment = selected(["resources"]);
  // 只有准备动作使用版本。两次点查共用同一份输入缓存和展开预算。
  if (object(fragment.resources)) {
    if (version !== undefined) fragment.version = version;
    else Object.assign(fragment, selected(["version"]));
  }
  return fragment;
}

export function commandFragment(
  doc: Json, pointer: string, file?: string, sources?: Record<string, string>, onRead?: (path: string) => void,
) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  if (!pointer.startsWith("#/defs/")) throw new Error("内部命令需要 #/defs/ 指针");
  const { read, collect } = manifestExpansion(doc, file, onRead && { onRead });
  return collect(read({ $ref: pointer }, pointer, "command"), sources, pointer.slice(1));
}

function expand(doc: Json, file?: string, trace?: ManifestTrace): Json {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const { read, collect, checkDefinitions } = manifestExpansion(doc, file, trace);
  const result = collect(read(manifestBody(doc), "", "root"));
  checkDefinitions("declaration");
  return result;
}

// onRead 接收实际读取的数据文件绝对路径，包括未用定义和被合并覆盖的分支。
// manifestReferences 只追踪保留在展开结果中的引用，不能代替读取记录。
export function expandManifest(doc: Json, file?: string, onRead?: (path: string) => void): Json {
  return expand(doc, file, onRead && { onRead });
}

// 内联清单必须仅凭交付文本就能展开。at 只用于报错，不能作为补读数据的基准。
export function checkInlineManifest(content: string, at: string): void {
  try {
    expandManifest(parseRequest(content, "yaml"));
  } catch (cause) {
    throw new Error(at + "：" + (cause instanceof Error ? cause.message : "清单无效"), { cause });
  }
}

export function manifestReferences(doc: Json, file: string) {
  const files = new Map<string, Set<string>>();
  const value = expand(doc, file, { references: files });
  if (!object(value)) throw new Error("项目清单顶层必须是对象");
  return { value, files };
}

export default (doc: Json) => expandManifest(doc);
