import { isAbsolute } from "node:path";
import { object } from "@just-run/contracts";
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
    entries: (await listEntries(manifest)).map(summary),
  };
}

// 动作只接受绝对清单路径，避免依赖执行器工作目录。
export async function describe(input: unknown) {
  if (!object(input) || typeof input.file !== "string" || !isAbsolute(input.file) || Object.keys(input).some(key => key !== "file")) {
    throw new Error("describe 需要 file（项目清单绝对路径）");
  }
  return JSON.parse(JSON.stringify(await describeManifest(await readAll(input.file))));
}

// 指定公开名称时才展开其详情；不调用动作或加载业务模块。
export async function entry(input: unknown) {
  if (!object(input) || typeof input.file !== "string" || !isAbsolute(input.file)
    || typeof input.name !== "string" || !input.name.trim()
    || input.kind !== undefined && input.kind !== "action" && input.kind !== "cli"
    || input.path !== undefined && (!Array.isArray(input.path) || !input.path.every(word => typeof word === "string"))
    || Object.keys(input).some(key => !["file", "name", "kind", "path"].includes(key))) {
    throw new Error("entry 需要 file（清单绝对路径）、name 和可选 kind、path");
  }
  if (input.path !== undefined && input.kind === "action") throw new Error("path 只适用于命令");
  if (input.kind === "action") {
    const [action] = await actionEntries(input.file, undefined, input.name);
    if (!action) throw new Error(input.name + "：找不到公开入口");
    return JSON.parse(JSON.stringify(describeAction(action)));
  }
  const kind = input.path === undefined ? input.kind : "cli";
  const manifest = await (kind === "cli" ? readCommands(input.file) : readEntries(input.file));
  const { listEntries } = await import("./discovery.ts");
  const { describe: describeEntry } = await import("./describe.ts");
  const matches = (await listEntries(manifest, undefined, input.name, kind)).filter(item => item.name === input.name && (!kind || item.kind === kind));
  if (!matches.length) throw new Error(input.name + "：找不到公开入口");
  const result = matches.map(item => describeEntry(item, { root: "jr", defaultCli: manifest.defaultCli, path: input.path as string[] | undefined }));
  return JSON.parse(JSON.stringify(result.length === 1 ? result[0] : result));
}
