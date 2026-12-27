import { execFile } from "node:child_process";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";
import { isStringArray, object, plainObject } from "@just-run/contracts/values";
import { loadEvidence } from "./load-evidence.ts";

const run = promisify(execFile);
const local = (spec: string) => isAbsolute(spec) || /^\.{1,2}(?:[/\\]|$)/.test(spec);

// Bun 遇到缺失模块通常不生成报告。仅按诊断给出的来源目录外置缺失目标，
// 不用整个项目共享的 "./foo" 屏蔽其他目录中可解析的导入。
function missingPaths(stderr: string) {
  const paths = new Set<string>();
  for (const [, spec, file] of stripVTControlCharacters(stderr).matchAll(/^error: Could not resolve:? "([^"\r\n*]+)"\r?\n\s+at (.+):\d+:\d+$/gm)) {
    if (local(spec) && isAbsolute(file)) paths.add(resolve(dirname(file), spec));
  }
  return [...paths].map(path => "--external=" + path);
}

async function build(root: string, entries: string[], temp: string) {
  const report = join(temp, "report.json");
  const args = ["--no-env-file", "--no-install", "--no-macros", "--config=" + join(temp, "bunfig.toml"),
    "build", ...entries, "--target=node", "--format=esm", "--packages=external",
    "--outdir=" + join(temp, "out"), "--metafile=" + report];
  const options = { cwd: root, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
  try {
    await run("bun", args, options);
  } catch (error) {
    // 启动失败与入口无关，不逐文件重试。解析失败只补试一次整批。
    if (!object(error)) return;
    if (error.code === "ENOENT" || error.code === "EACCES") return null;
    const missing = typeof error.stderr === "string" ? missingPaths(error.stderr) : [];
    if (!missing.length) return;
    try { await run("bun", [...args, ...missing], options); } catch { return; }
  }
  try {
    const data: unknown = JSON.parse(await readFile(report, "utf8"));
    if (plainObject(data) && plainObject(data.inputs)) return data.inputs;
  } catch { /* 无法读取有效报告，交给调用方标记未知。 */ }
}

// 用 Bun 追踪导入图，再从语法树补查加载。两步都不执行输入或返回诊断中的源码。
export async function imports(input: unknown) {
  if (!plainObject(input) || typeof input.root !== "string" || !isAbsolute(input.root)
    || !isStringArray(input.files) || input.files.some(file => !isAbsolute(file))) {
    throw new Error("imports：root 和 files 必须是绝对路径");
  }
  const root = resolve(input.root);
  const files = [...new Set(input.files.map(file => resolve(file)))];
  const edges: Array<{ from: string; spec: string; to?: string }> = [];
  const unknown: Array<{ file: string; reason: string }> = [];
  const seen = new Set<string>();
  function addUnknown(file: string, reason: string) {
    const key = JSON.stringify([file, reason]);
    if (!seen.has(key)) { seen.add(key); unknown.push({ file, reason }); }
  }
  function addEdge(edge: { from: string; spec: string; to?: string }) {
    const key = JSON.stringify(edge);
    if (!seen.has(key)) { seen.add(key); edges.push(edge); }
  }
  function external(from: string, spec: string) {
    if (isBuiltin(spec)) return;
    // 可选的相对加载和 file: URL 也可能被外置，不能把它们当成包名。
    if (local(spec) || /^[a-z][a-z0-9+.-]*:/i.test(spec)) addUnknown(from, "无法解析导入目标");
    else addEdge({ from, spec });
  }
  if (!files.length) return { imports: edges, unknown };

  await using temp = await mkdtempDisposable(resolve(tmpdir(), "jr-imports-"));
  const sources = new Set<string>();
  const resolutions = new Map<string, Map<string, "local" | "external">>();
  async function collect(entries: string[]): Promise<void> {
    const inputs = await build(root, entries, temp.path);
    if (inputs === null) {
      for (const file of entries) addUnknown(file, "无法启动 Bun，请检查项目目录和 Bun 环境");
      return;
    }
    if (!inputs) {
      // 二分隔离坏入口，避免因一个语法错误逐个重建所有正常入口。
      if (entries.length === 1) return addUnknown(entries[0], "构建分析失败，请检查入口和语法");
      const mid = Math.floor(entries.length / 2);
      await collect(entries.slice(0, mid));
      await collect(entries.slice(mid));
      return;
    }
    for (const [name, value] of Object.entries(inputs)) {
      const from = resolve(root, name);
      const path = relative(root, from);
      if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) continue;
      if (!plainObject(value) || !Array.isArray(value.imports)) { addUnknown(from, "无效的构建报告"); continue; }
      sources.add(from);
      for (const item of value.imports) {
        if (!plainObject(item) || typeof item.path !== "string") { addUnknown(from, "无效的构建导入报告"); continue; }
        // Bun 为 CommonJS 包装注入的内部边不是源码导入。
        if (!item.external && item.path === "bun:wrap" && item.original === undefined) continue;
        const spec = typeof item.original === "string" ? item.original : item.path;
        // Bun 可能把 require.resolve("pkg" + "/api") 的首段当成完整包名。
        // 外置解析优先采用语法树的完整实参；无法补查时保留构建图。
        if (item.kind === "require-resolve") {
          const specs = resolutions.get(from) ?? new Map<string, "local" | "external">();
          specs.set(spec, item.external ? "external" : "local");
          resolutions.set(from, specs);
          if (item.external) continue;
        }
        if (!item.external) addEdge({ from, spec, to: resolve(root, item.path) });
        else external(from, spec);
      }
    }
  }
  await writeFile(join(temp.path, "bunfig.toml"), "");
  await collect(files);
  await loadEvidence(sources, temp.path, file => ({
    external: (spec, standardResolve) => {
      if (standardResolve && resolutions.get(file)?.get(spec) === "local") return;
      external(file, spec);
    },
    checked: () => resolutions.delete(file),
    unknown: reason => addUnknown(file, reason),
  }));
  for (const [file, specs] of resolutions) {
    for (const [spec, kind] of specs) if (kind === "external") external(file, spec);
  }
  return { imports: edges, unknown };
}
