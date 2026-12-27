import { hash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { absent, checkDirectory, regularFile, relativeWithin } from "@just-run/paths";
import { readDocument } from "@just-run/dsl/document";
import {
  checkArtifactPaths, readDeliveryDocumentation, readPackageDocumentation, splitDocs, type DeliveryDocumentation,
} from "@just-run/sources/release";
import type { FullManifest } from "@just-run/declarations/manifest";
import { isStringArray, text, object } from "@just-run/contracts/values";

export type ResourceMap = Record<string, string | { content: string }>;

// 只有显式构建会加载受信的准备动作。模块可以跨项目复用，返回的文件仍须位于声明项目内。
async function collect({ file, doc, version }: FullManifest, dir: string, archiveDir?: string) {
  const root = dirname(file);
  const at = file + " resources";
  const resources: [string, ResourceMap[string]][] = [];
  if (relativeWithin(dir, root) !== undefined) throw new Error(at + "：请使用独立输出目录");
  // pack 的暂存目录与最终压缩包分离。解析已有父目录的链接，不提前创建输出目录。
  if (archiveDir) {
    let parent = archiveDir;
    while (dirname(parent) !== parent && !await lstat(parent).catch(absent)) parent = dirname(parent);
    archiveDir = join(await realpath(parent), relative(parent, archiveDir));
  }

  async function source(value: string) {
    const path = resolve(root, value);
    const local = relativeWithin(root, path);
    if (!local || relativeWithin(dir, path) !== undefined || /[:\0]/.test(local) || value.split(/[\\/]/).includes("..")) {
      throw new Error(at + "：需要项目内且不在输出目录中的资源路径 " + value);
    }
    await checkDirectory(dirname(path), root);
    return path;
  }

  // 显式源路径只解析一次。递归时子项来自已检查的目录，每一层仍用 lstat 拒绝链接。
  async function addPath(name: string, path: string) {
    const info = await lstat(path);
    if (info.isFile()) resources.push([name, path]);
    else if (info.isDirectory()) {
      if (relativeWithin(path, dir) !== undefined || archiveDir && relativeWithin(await realpath(path), archiveDir) !== undefined) {
        throw new Error(at + "：资源目录包含输出目录 " + path);
      }
      for (const child of (await readdir(path)).sort()) await addPath(name + "/" + child, join(path, child));
    } else throw new Error(at + "：需要普通文件或目录 " + path);
  }

  const spec = doc.resources;
  if (Array.isArray(spec)) {
    for (const value of spec) {
      const path = text(value, at);
      await addPath(path.replace(/^\.\//, "").replace(/\/$/, ""), await source(path));
    }
    return resources;
  }
  let mapping: unknown;
  if (typeof spec === "string") {
    const path = await source(spec);
    if (!await regularFile(path)) throw new Error(at + "：映射文件不存在 " + path);
    mapping = await readDocument(path);
  } else if (object(spec) && typeof spec.call === "string" && Object.keys(spec).length === 1) {
    const { loadModule } = await import("@just-run/local/modules");
    const { createRuntime } = await import("@just-run/execution");
    const action = "resources";
    const binding = await loadModule(spec.call, root, at + ".call", { version });
    const runtime = createRuntime(new Map([[action, binding]]));
    const [row] = await runtime.run([{ id: action, action, input: { root, version }, sources: {} }], at);
    mapping = row.result;
  } else throw new Error(at + "：需要路径数组、映射文件或 {call: 模块路径#导出名}");
  if (!object(mapping)) throw new Error(at + "：需要包内路径到资源的映射");
  for (const [key, value] of Object.entries(mapping)) {
    const name = key.replace(/^\.\//, "");
    if (typeof value === "string") await addPath(name, await source(value));
    else if (object(value) && typeof value.content === "string" && Object.keys(value).length === 1) {
      resources.push([name, { content: value.content }]);
    } else throw new Error(at + " " + key + "：需要源路径或 {content: 字符串}");
  }
  return resources;
}

export function documentMapper({ file, doc }: FullManifest, sources?: Map<string, string>) {
  // 挂载已制包的命令再构建时，包中可能只有改名后的页面。旧包缺证据时不借同名文件。
  const previous = doc.documentation;
  const packed = previous !== undefined && isStringArray(doc.resources) ? new Set(doc.resources) : undefined;
  function map(spec: Record<string, unknown>, at: string, plugin: boolean): DeliveryDocumentation {
    const { path, fragment } = spec.docs === undefined ? { path: "README.md" } : splitDocs(spec.docs, at + ".docs");
    let source = path;
    if (packed) {
      const prior = plugin || spec.documentation === undefined
        ? readPackageDocumentation(previous, packed, file + " documentation", plugin ? undefined : path)
        : readDeliveryDocumentation(spec.documentation, packed, at + ".documentation", "entry");
      if (prior.status !== "mapped") return prior;
      if (prior.fragment !== undefined && prior.fragment !== fragment) throw new Error(at + "：文档章节与 docs 不符");
      source = prior.entry;
    }
    const entry = sources?.get(source);
    if (!entry) return { status: spec.docs === undefined && object(doc.resources) ? "unknown" : "unavailable" };
    // 入口的章节保留在原 docs 中，插件首页还要供锁和尾标单独定位。
    return plugin && fragment !== undefined ? { status: "mapped", entry, fragment } : { status: "mapped", entry };
  }
  return {
    plugin(keepSources = false) {
      const mapping = map(doc, file, true);
      if (!keepSources) return mapping;
      // 再次制包时资源已按目标路径平铺，不能据此反推最初的来源。
      if (packed) return object(previous) && object(previous.sources) ? { ...mapping, sources: previous.sources } : mapping;
      return { ...mapping, sources: Object.fromEntries(sources ?? []) };
    },
    entry(spec: Record<string, unknown>, at: string) {
      if (spec.docs !== undefined) spec.documentation = map(spec, file + " " + at, false);
    },
  };
}

// 暂存区和 Bun 的中间文件分开，构建记录只保留可交付的路径与摘要。
export async function stageResources(definition: FullManifest, dir: string, stage: string, reserved: string[], archiveDir?: string) {
  const resources = await collect(definition, dir, archiveDir);
  checkArtifactPaths([...reserved, ...resources.map(([name]) => name)]);
  const report: Record<string, { sha256: string }> = Object.create(null);
  // 每个提供方只索引实际读取的源文件。生成的同名内容不能证明文件身份。
  const sources = new Map<string, string>();
  for (const [name, value] of resources) {
    if (typeof value === "string") {
      const path = relative(dirname(definition.file), value).split(sep).join("/");
      if (!sources.has(path)) sources.set(path, name);
    }
    const output = join(dir, name);
    await checkDirectory(dirname(output), dir);
    await regularFile(output);
    const target = join(stage, "resources", name);
    const data = typeof value === "string" ? await readFile(value) : Buffer.from(value.content);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, data, { flag: "wx" });
    report[name] = { sha256: hash("sha256", data) };
  }
  return { report, sources };
}
