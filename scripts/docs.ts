import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { collectProjectFiles, markdownLinkValidation } from "@zxyycom/vibe-check";

// 使用磁盘上的工作树，沿用 Vibe Check 对 dist、node_modules、vendor 等目录的排除。
const markdown = "*.{[mM][dD],[mM][aA][rR][kK][dD][oO][wW][nN]}";
export const documentationLinks = markdownLinkValidation({
  files: {
    patterns: [
      markdown,
      "{docs,clients,examples,packages,plugins,skills/just-run,changes}/**/" + markdown,
      ".agents/skills/performance-optimization/**/" + markdown,
      "!**/.local/**",
    ],
  },
  findingPolicy: "blocking",
  // 全仓已超过默认的 1,000 次目标引用。保留单文件上限，按实际引用量检查。
  limits: { maxTargetReads: false, maxOccurrences: false },
});

const entries = ["README.md", "AGENTS.md", "skills/just-run/SKILL.md"];

// 结构提示只跟随本仓正文的相对行内链接；完整链接语法和锚点由门禁判定。
function inspectPage(file: string, text: string) {
  const directory = posix.dirname(file);
  const links = new Set<string>();
  const lines = text.split("\n");
  let fence = "";
  let start = 0;
  let longest = { line: 1, lines: 0 };
  function finish(end: number) {
    if (end - start > longest.lines) longest = { line: start + 1, lines: end - start };
    start = end;
  }
  for (const [index, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (/^ {0,3}#{1,6}\s/.test(line)) finish(index);
    const prose = line.replace(/(`+).*?\1/g, "");
    for (const [, path] of prose.matchAll(/(?<!!)\[[^\]]*\]\(([^\s?#)]+)/g)) {
      if (/^(?:\/|[a-z][\w+.-]*:)/i.test(path)) continue;
      try {
        links.add(posix.join(directory, decodeURIComponent(path)));
      } catch {
        // 无效转义交给链接检查。
      }
    }
  }
  finish(lines.length);
  return { file, directory, links, length: text.length, longest };
}

function review(projectRoot: string) {
  const files = collectProjectFiles({ projectRoot, selection: documentationLinks.options.files });
  // 这些集合由专用工具发现，包括 Decision 示例数据。仍检查其中的链接。
  const pages = files.filter(file => !/^(changes|docs\/records\/decisions|examples\/decision\/sample decisions)\//.test(file))
    .map(file => inspectPage(file, readFileSync(join(projectRoot, file), "utf8").replace(/\r\n/g, "\n").trimEnd()));
  const byFile = new Map(pages.map(page => [page.file, page]));
  const reached = new Set(entries);
  for (const file of reached) {
    for (const target of byFile.get(file)?.links ?? []) {
      if (byFile.has(target)) reached.add(target);
    }
  }

  console.log(`结构审阅（仅提示）：工作树 ${files.length} 页，扣除工具管理的集合后 ${pages.length} 页。`);
  console.log("较长页面（前 8，最长区段按相邻标题分隔）：");
  for (const page of pages.toSorted((a, b) => b.length - a.length).slice(0, 8)) {
    console.log(`  ${page.file}:${page.longest.line}  全页 ${page.length} 字符，最长区段 ${page.longest.lines} 行`);
  }
  console.log("目录直属文档数（前 8）：");
  const groups = Map.groupBy(pages, page => page.directory);
  for (const [dir, group] of [...groups].sort((a, b) => b[1].length - a[1].length).slice(0, 8)) {
    console.log(`  ${dir}/  ${group.length} 页`);
  }
  for (const { file, directory } of pages) {
    if ((directory === "." && !entries.includes(file)) || (directory === "docs" && file !== "docs/document-navigation.md")) {
      console.log("建议移入领域目录：" + file);
    }
  }
  const missing = pages.filter(page => !reached.has(page.file));
  console.log(`从 ${entries.join("、")} 沿正文行内链接未发现 ${missing.length} 页：`);
  for (const page of missing) console.log("  " + page.file);
}

if (import.meta.main) review(join(import.meta.dirname, ".."));
