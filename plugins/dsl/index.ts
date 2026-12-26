import { object, type Json } from "@just-run/contracts";
import type { Selection } from "./expansion.ts";
import { manifestExpansion } from "./manifest.ts";

// defs 属于引用原文，不是根 $ref 或 $merge 的同级声明。
function manifestBody({ defs, ...body }: Record<string, Json>) {
  return body;
}

function selectManifest(doc: Json, file: string, byName = false) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const manifest = "$ref" in doc || "$merge" in doc ? manifestBody(doc) : doc;
  const { read, collect } = manifestExpansion(doc, file);
  return (fields: readonly string[], exports: readonly string[] = []) => {
    const selection = new Map<string, Selection | undefined>(fields.map(key => [key, undefined]));
    selection.delete("defs");
    if (byName && selection.has("commands")) selection.set("commands", "byName");
    if (exports.length || selection.has("exports")) {
      selection.set("exports", new Map<string, Selection | undefined>(exports.map(key => [key, byName ? "byName" : undefined])));
    }
    if (!selection.size) return {};
    const result = collect(read(manifest, "", "root", selection));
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

// 只为按名分派使用。枚举键不读取入口值；取值时沿用同一份文档缓存、合并顺序与展开预算。
export function entryFields(doc: Json, file: string, fields: readonly string[], groups: readonly string[]) {
  return selectManifest(doc, file, true)(fields, groups);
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

export function commandFragment(doc: Json, pointer: string, file?: string) {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  if (!pointer.startsWith("#/defs/")) throw new Error("内部命令需要 #/defs/ 指针");
  const { read, collect } = manifestExpansion(doc, file);
  return collect(read({ $ref: pointer }, pointer, "command"));
}

function expand(doc: Json, file?: string, files?: Map<string, Set<string>>): Json {
  if (!object(doc)) throw new Error("项目清单顶层必须是对象");
  const { read, collect, checkDefinitions } = manifestExpansion(doc, file, files);
  const result = collect(read(manifestBody(doc), "", "root"));
  checkDefinitions("declaration");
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
