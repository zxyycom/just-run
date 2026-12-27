import { lstatSync } from "node:fs";
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from "node:path";
import { collectProjectFiles, markdownLinkValidation } from "@zxyycom/vibe-check";
import type { Context } from "@just-run/contracts";
import { object, type Json } from "@just-run/contracts/values";
import type { ReviewResult } from "../plugins/extensions/document-review/review.ts";
import type { Documentation } from "@just-run/declarations/documentation";

// build 可以是源码项目名。入口和页面都跳过生成物、外部依赖和本地状态。
const projectTrees = "{examples,plugins,skills}";
const excluded = "!**/{.git,.local,node_modules,dist,target,vendor}/**";
const markdown = "*.{[mM][dD],[mM][aA][rR][kK][dD][oO][wW][nN]}";
export const documentationLinks = markdownLinkValidation({
  files: {
    useDefaultExcludes: false,
    patterns: [
      markdown,
      projectTrees + "/**/" + markdown,
      "{docs,changes}/**/" + markdown,
      ".agents/skills/performance-optimization/**/" + markdown,
      excluded,
    ],
  },
  findingPolicy: "blocking",
  // 全仓已超过默认的 1,000 次目标引用。保留单文件上限，按实际引用量检查。
  limits: { maxTargetReads: false, maxOccurrences: false },
});

const entries = ["README.md", "AGENTS.md", "skills/just-run/SKILL.md"];
const reviewAt = { characters: 8000, lines: 200, section: 40, line: 120, paragraph: 160 };
const managed = /^(changes|docs\/records\/decisions|examples\/decision\/sample decisions)\//;
const clientRoot = "plugins/client-*";
const clientPackages = ["pyproject.toml", "Cargo.toml"];
const markers = ["jr.yaml", "package.json", ...clientPackages];
const sourcePatterns = ["jr.yaml", projectTrees + "/**/jr.yaml", "plugins/**/package.json",
  ...clientPackages.map(name => clientRoot + "/" + name)];

// 示例和测量清单仍可提供阅读入口，但不单独要求插件说明。
function pluginSource(file: string) {
  return file.startsWith("plugins/") && markers.includes(basename(file))
    && !/\/(examples|benchmarks|tests?|fixtures|_resources)\//.test(file);
}

// 点查和全仓按相同优先级选一个入口，不依赖文件名字典序。
function selectedSource(directory: string, prefix: string) {
  for (const name of markers) {
    if (clientPackages.includes(name) && !matchesGlob(prefix, clientRoot)) continue;
    const file = join(directory, name);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile()) throw new Error(file + "：需要普通文件");
    return file;
  }
  return join(directory, "jr.yaml"); // 由清单读取器报告缺失。
}

function inventory(projectRoot: string, all: boolean) {
  const markdownFiles = documentationLinks.options.files;
  const patterns = all ? [...sourcePatterns, ...markdownFiles.patterns] : markdownFiles.patterns;
  const paths = collectProjectFiles({ projectRoot, selection: { ...markdownFiles, patterns } });
  const files: string[] = [];
  const projects = new Map<string, string>();
  for (const path of paths) {
    const name = basename(path);
    if (!markers.includes(name)) {
      files.push(path);
      continue;
    }
    // 配套材料里的清单不产生入口，Markdown 仍须从正文可达。
    if (path.includes("/_resources/") || name !== "jr.yaml" && !pluginSource(path)) continue;
    const dir = dirname(path);
    const prior = projects.get(dir);
    if (!prior || markers.indexOf(name) < markers.indexOf(prior)) projects.set(dir, name);
  }
  const sources = Array.from(projects, ([dir, name]) => join(projectRoot, dir, name));
  return { files, sources };
}

// describe 回调只返回阅读入口。仓库单独检查核心清单的明示摘要，不展开命令和动作。
async function guideIssues(guides: { source: string; doc: Documentation }[], display: (file: string) => string) {
  const gaps: string[] = [];
  if (!guides.length) return gaps;
  const { readDocument } = await import("@just-run/dsl/document");
  const { expandFields } = await import("@just-run/dsl");
  const fields = ["name", "description"];
  for (const { source, doc } of guides) {
    const issues: string[] = [];
    if (basename(source) !== "jr.yaml") issues.push("缺 jr.yaml");
    else {
      const raw = await readDocument(source);
      let summary;
      try {
        summary = expandFields(raw, source, fields);
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : "清单格式错误";
        throw new Error(source + "：无法展开插件摘要，" + reason, { cause });
      }
      for (const field of fields) {
        const value = summary[field];
        if (typeof value !== "string" || !value.trim()) issues.push(`jr.yaml 的 ${field} 需要非空字符串`);
      }
    }
    const dir = dirname(source);
    if (doc.status !== "available" || doc.entry !== join(dir, "README.md")) issues.push("未定位到同目录 README.md");
    if (issues.length) gaps.push(`  ${display(dir)}：${issues.join("；")}`);
  }
  return gaps;
}

function reportLength(group: string, pages: ReviewResult["pages"], log: (line: string) => void) {
  log(`\n${group}（${pages.length} 页）`);
  const large = pages.filter(page => page.large);
  log(`长页（>${reviewAt.characters} 字符、>${reviewAt.lines} 行或相邻标题间 >${reviewAt.section} 行）：${large.length} 页`);
  for (const page of large.sort((a, b) => b.length - a.length)) {
    log(`  ${page.file}:${page.longest.line}  全页 ${page.length} 字符 / ${page.lines} 行，最长区段 ${page.longest.lines} 行`);
  }
  for (const key of ["line", "paragraph"] as const) {
    const label = key === "line" ? "单行" : "段落";
    const dense = pages.filter(page => page[key].locations.length);
    const total = dense.reduce((sum, page) => sum + page[key].locations.length, 0);
    log(`正文${label}估计超过 ${reviewAt[key]} 字符：${dense.length} 页 / ${total} 处。`);
    if (dense.length > 8) log("  按最长值列前 8 页，指定文件可查看全部位置。");
    for (const page of dense.sort((a, b) => b[key].length - a[key].length).slice(0, 8)) {
      const { line, length, locations } = page[key];
      log(`  ${page.file}:${line}  最长 ${length} 字符，超出 ${locations.length} 处`);
    }
  }
}

// 这些选择是 JR 仓库的维护策略，不属于通用审阅动作。
export async function run(input: Json, ctx: Context) {
  if (!object(input)) throw new Error("文档审阅需要作者调用参数和回调");
  const { readInvocation } = await import("@just-run/build/inputs");
  const { file, args } = await readInvocation(input, ctx);
  const projectRoot = dirname(file);
  const projectIndex = args.indexOf("--project");
  if (projectIndex >= 0 && (args.length !== 2 || projectIndex !== 0)) throw new Error("用法：docs [文件...] 或 docs --project <项目目录或 jr.yaml>");
  const selectedProject = projectIndex >= 0 ? resolve(args[1]) : undefined;
  const display = (file: string) => relative(projectRoot, file).replaceAll(sep, "/");
  const directory = selectedProject?.endsWith(".yaml") ? dirname(selectedProject) : selectedProject;
  const prefix = directory ? display(directory) : "";
  if (prefix === ".." || prefix.startsWith("../") || isAbsolute(prefix)) throw new Error("项目不在仓库审阅范围：" + selectedProject);
  const { files, sources } = inventory(projectRoot, !args.length);
  const logLines: string[] = [];
  const log = (line: string) => logLines.push(line);
  if (args.length && !selectedProject) {
    const available = new Set(files);
    const selected = args.map(path => {
      const file = resolve(path);
      if (!available.has(display(file))) throw new Error("文件不在文档审阅范围：" + path);
      return file;
    });
    const result = await ctx.call(input.review, { files: selected, entries: selected, limits: reviewAt }) as ReviewResult;
    for (const page of result.pages) {
      const file = display(page.file);
      log(`${file}  全页 ${page.length} 字符 / ${page.lines} 行，最长区段 ${page.longest.lines} 行（第 ${page.longest.line} 行起）`);
      log(`  正文单行 >${reviewAt.line} 字符的行号：${page.line.locations.join("、") || "无"}`);
      log(`  正文段落 >${reviewAt.paragraph} 字符的起始行号：${page.paragraph.locations.join("、") || "无"}`);
    }
    return logLines.join("\n") + "\n";
  }
  const pages = files.filter(file => !managed.test(file) && (!prefix || file.startsWith(prefix + "/")))
    .map(file => join(projectRoot, file));
  if (selectedProject) sources.push(selectedProject.endsWith(".yaml") ? selectedProject : selectedSource(selectedProject, prefix));
  const { manifests = [], packages = [] } = Object.groupBy(sources, file => file.endsWith(".yaml") ? "manifests" : "packages");
  const docs = manifests.length ? await ctx.call(input.describe, { files: manifests }) : [];
  if (!Array.isArray(docs) || docs.length !== manifests.length) throw new Error("项目清单与阅读入口数量不一致");
  const roots = selectedProject ? [] : entries.map(file => join(projectRoot, file));
  const missing: string[] = [], unknown: string[] = [];
  const guides: { source: string; doc: Documentation }[] = [];
  let plugins = 0;
  function record(source: string, doc: Documentation) {
    if (doc.status === "available") roots.push(doc.entry);
    const file = display(source);
    const plugin = pluginSource(file);
    if (!selectedProject && !plugin) return;
    plugins++;
    const path = selectedProject ? source : file;
    if (doc.status === "unavailable") missing.push(path);
    if (doc.status === "unknown") unknown.push(path);
    if (plugin && !file.startsWith("plugins/extensions/")) guides.push({ source, doc });
  }
  for (const [index, doc] of docs.entries()) {
    const source = manifests[index];
    if (object(doc) && (doc.status === "unknown" || doc.status === "unavailable")) record(source, { status: doc.status });
    else if (object(doc) && doc.status === "available" && typeof doc.entry === "string" && isAbsolute(doc.entry)) {
      record(source, { status: doc.status, entry: doc.entry });
    } else throw new Error(source + "：describe 回调未返回有效的阅读入口状态或绝对路径");
  }
  if (packages.length) {
    const available = new Set(pages);
    for (const pkg of packages) {
      const entry = join(dirname(pkg), "README.md");
      record(pkg, available.has(entry) ? { status: "available", entry } : { status: "unavailable" });
    }
  }
  const gaps = await guideIssues(guides, display);
  const result = await ctx.call(input.review, { files: pages, entries: roots, limits: reviewAt }) as ReviewResult;
  const reviewed = result.pages.map(page => ({ ...page, file: display(page.file), directory: display(page.directory) || "." }));
  log(`结构审阅（仅提示）：工作树 ${files.length} 页，本次范围 ${reviewed.length} 页。`);
  if (!selectedProject) log(`插件阅读入口：共 ${plugins} 个，缺失 ${missing.length} 个，无法确认 ${unknown.length} 个。`);
  for (const path of missing) log("项目未提供可读文档入口：" + path);
  for (const path of unknown) log("无法确认项目文档入口：" + path);
  if (!selectedProject || guides.length) log(`核心插件说明：共 ${guides.length} 个，待补 ${gaps.length} 个。`);
  for (const gap of gaps) log(gap);
  // 资源和正文共用阅读路径，篇幅分开看，避免样本或模板淹没操作说明。
  const sections = Map.groupBy(reviewed, page => {
    if (page.directory.split("/").includes("_resources")) return "配套资源";
    return page.file.startsWith("docs/records/") ? "项目记录" : "现行说明";
  });
  for (const [name, group] of sections) reportLength(name, group, log);
  if (!selectedProject) {
    const groups = Map.groupBy(reviewed, page => page.directory);
    log("目录直属文档数（前 8）：");
    for (const [dir, group] of [...groups].sort((a, b) => b[1].length - a[1].length).slice(0, 8)) log(`  ${dir}/  ${group.length} 页`);
    for (const { file, directory } of reviewed) {
      if ((directory === "." && !entries.includes(file)) || (directory === "docs" && file !== "docs/document-navigation.md")) log("建议移入领域目录：" + file);
    }
    const separate = files.filter(file => managed.test(file));
    log(`工具管理的文档（另列，${separate.length} 页）：`);
    for (const file of separate) log("  " + file);
  }
  log(`从所选入口沿正文行内链接未发现 ${result.unreachable.length} 页：`);
  for (const file of result.unreachable) log("  " + display(file));
  return logLines.join("\n") + "\n";
}

if (import.meta.main) {
  const { authorCommand } = await import("@just-run/build/author");
  // 先完成模块初始化，作者请求才能加载本模块导出的动作。
  authorCommand(resolve(import.meta.dirname, "../jr.yaml"), "docs", process.argv.slice(2)).then(output => {
    if (typeof output !== "string") throw new Error("文档审阅请求未返回文本");
    process.stdout.write(output);
  }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
