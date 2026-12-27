import { isAbsolute } from "node:path";
import { isStringArray, plainObject, type Json } from "@just-run/contracts/values";
import { readAll, readCommands, readEntries, type FullManifest } from "./manifest.ts";
import { actionEntries } from "./resolution.ts";
import { describeAction } from "./details.ts";
import { sourceDocumentation } from "./documentation.ts";
export { documentation, artifactDocumentation, sourceDocumentation } from "./documentation.ts";

export async function describeManifest(manifest: FullManifest) {
  const { listEntries } = await import("./discovery.ts");
  const { manifestDetails, summary } = await import("./describe.ts");
  return {
    name: manifest.name, version: manifest.version, description: manifest.description,
    ...manifestDetails(manifest), documentation: await sourceDocumentation(manifest),
    entries: (await listEntries(manifest, undefined, undefined, undefined, "browse")).map(summary),
  };
}

// 动作只接受绝对清单路径，避免依赖执行器工作目录。
export async function describe(input: unknown): ReturnType<typeof describeManifest> {
  if (!plainObject(input) || typeof input.file !== "string" || !isAbsolute(input.file) || Object.keys(input).some(key => key !== "file")) {
    throw new Error("describe 需要 file（项目清单绝对路径）");
  }
  return JSON.parse(JSON.stringify(await describeManifest(await readAll(input.file))));
}

// 指定公开名称时才展开其详情；不调用动作或加载业务模块。
export async function entry(input: unknown): Promise<Json> {
  if (!plainObject(input) || typeof input.file !== "string" || !isAbsolute(input.file)
    || typeof input.name !== "string" || !input.name.trim()
    || input.kind !== undefined && input.kind !== "action" && input.kind !== "cli"
    || input.path !== undefined && !isStringArray(input.path)
    || Object.keys(input).some(key => !["file", "name", "kind", "path"].includes(key))) {
    throw new Error("entry 需要 file（清单绝对路径）、name 和可选 kind、path");
  }
  const { file, name, path } = input;
  if (input.kind === "action") {
    if (path !== undefined) throw new Error("path 只适用于命令");
    const [action] = await actionEntries(file, undefined, name, undefined, "browse");
    if (!action) throw new Error(name + "：找不到公开入口");
    return JSON.parse(JSON.stringify(describeAction(action)));
  }
  const kind = path === undefined ? input.kind : "cli";
  const manifest = await (kind === "cli" ? readCommands(file) : readEntries(file));
  const { listEntries } = await import("./discovery.ts");
  const { describe: describeEntry } = await import("./describe.ts");
  const matches = await listEntries(manifest, undefined, name, kind, "browse");
  if (!matches.length) throw new Error(name + "：找不到公开入口");
  const result = matches.map(item => describeEntry(item, { root: "jr", defaultCli: manifest.defaultCli, path }));
  return JSON.parse(JSON.stringify(result.length === 1 ? result[0] : result));
}
