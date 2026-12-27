import { lstat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { isStringArray, object, plainObject, type Json } from "@just-run/contracts/values";
import { readDocument } from "@just-run/dsl/document";
import { readActions, readAll, readCommands, readEntries, type FullManifest } from "./manifest.ts";
import { actionEntries } from "./resolution.ts";
import { describeAction } from "./details.ts";
import { sourceDocumentation, verifyCachedCommand } from "./documentation.ts";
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
  const { name, path } = input;
  if (input.kind === "action" && path !== undefined) throw new Error("path 只适用于命令");
  const file = resolve(input.file);
  const raw = await readDocument(file);
  if (input.kind === "action") {
    const [action] = await actionEntries(await readActions(file, raw), undefined, name, undefined, "browse");
    if (!action) throw new Error(name + "：找不到公开入口");
    return JSON.parse(JSON.stringify(await describeAction(action, { file, raw })));
  }
  const kind = path === undefined ? input.kind : "cli";
  const manifest = await (kind === "cli" ? readCommands(file, raw) : readEntries(file, raw));
  const { listEntries } = await import("./discovery.ts");
  const { describe: describeEntry } = await import("./describe.ts");
  const matches = await listEntries(manifest, undefined, name, kind, "browse");
  if (!matches.length) throw new Error(name + "：找不到公开入口");
  const context = { root: "jr", defaultCli: manifest.defaultCli, path, manifest: { file, raw } };
  const result = await Promise.all(matches.map(async item => {
    if (item.kind !== "cli" || item.tree || !/\.mjs$/i.test(item.entry)) return describeEntry(item, context);
    const pin = await verifyCachedCommand(item);
    // 离线副本没有缓存锁，命令树仍在脚本尾标里。普通脚本缺失时仍可查询清单声明。
    if (!pin) {
      const info = await lstat(item.entry).catch(error => {
        if (!object(error) || error.code !== "ENOENT") throw error;
      });
      if (!info) return describeEntry(item, context);
      if (!info.isFile()) throw new Error(item.entry + "：需要普通制品文件");
    }
    const { readDescription } = await import("./artifact.ts");
    const data = await readDescription(item.entry, name, path ?? [], item);
    const artifact = data && { root: dirname(item.entry), tree: data.tree, resources: data.resources, pin };
    return describeEntry(item, { ...context, artifact });
  }));
  return JSON.parse(JSON.stringify(result.length === 1 ? result[0] : result));
}
