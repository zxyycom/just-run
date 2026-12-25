import { readFileSync } from "node:fs";
import { join, posix, relative, resolve, sep } from "node:path";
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
const reviewAt = { characters: 8000, lines: 200, section: 40, line: 120, paragraph: 160 };

// 只估算本仓常用的行内写法。保留链接文字和行内代码，省去地址和排版标记。
function proseLength(text: string) {
  // 先去掉地址，跳过代码里的链接示例；再处理链接文字中的排版。
  const labels = text.replace(/((`+).*?\2)|!?\[([^\]]*)\]\([^)]+\)/g, "$1$3");
  const visible = labels.replace(/(`+)(.*?)\1|\*\*/g, "$2");
  return [...visible.trim()].length;
}

function measure(limit: number) {
  let longest = { line: 0, length: 0 };
  const locations: number[] = [];
  return {
    add(line: number, length: number) {
      if (length > limit) locations.push(line);
      if (length > longest.length) longest = { line, length };
    },
    result: () => ({ ...longest, locations }),
  };
}

// 结构提示只跟随本仓正文的相对行内链接；完整链接语法和锚点由门禁判定。
function collectLinks(line: string, directory: string, links: Set<string>) {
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

export function inspectPage(file: string, source: string) {
  const directory = posix.dirname(file);
  const links = new Set<string>();
  const text = source.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const frontMatterEnd = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  const lineSize = measure(reviewAt.line);
  const paragraphSize = measure(reviewAt.paragraph);
  let paragraphStart = 0;
  let paragraphLength = 0;
  function endParagraph() {
    paragraphSize.add(paragraphStart, paragraphLength);
    paragraphLength = 0;
  }

  let start = frontMatterEnd + 1;
  let longest = { line: 1, lines: 0 };
  function endSection(end: number) {
    if (end - start > longest.lines) longest = { line: start + 1, lines: end - start };
    start = end;
  }

  let quoteDepth = 0;
  let fence = "";
  for (let index = frontMatterEnd + 1; index < lines.length; index++) {
    const raw = lines[index];
    const quote = /^ {0,3}(?:> ?)+/.exec(raw)?.[0] ?? "";
    const depth = quote.replaceAll(" ", "").length;
    if (fence && depth > quoteDepth) continue; // 围栏中的 > 是示例内容。
    if (depth !== quoteDepth) {
      endParagraph();
      quoteDepth = depth;
      fence = "";
    }
    const line = raw.slice(quote.length);
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    if (marker) {
      endParagraph();
      fence = marker;
      continue;
    }
    // 表格和标题仍参与导航，正文按空行、块边界和新列表项分段。
    collectLinks(line, directory, links);
    const heading = /^ {0,3}#{1,6}\s/.test(line);
    if (heading && !quoteDepth) endSection(index);
    const body = line.trim();
    if (!body || heading || body.startsWith("|") || body === "---") {
      endParagraph();
      continue;
    }
    const item = body.replace(/^(?:[-+*]|\d+[.)])\s+/, "");
    if (item !== body) endParagraph();
    const length = proseLength(item);
    lineSize.add(index + 1, length);
    if (!paragraphLength) paragraphStart = index + 1;
    else paragraphLength++; // Markdown 软换行按一个空格估算
    paragraphLength += length;
  }
  endParagraph();
  endSection(lines.length);
  return {
    file, directory, links, length: [...text].length, lines: lines.length, longest,
    line: lineSize.result(), paragraph: paragraphSize.result(),
  };
}

function reportLength(group: string, pages: ReturnType<typeof inspectPage>[]) {
  console.log(`\n${group}（${pages.length} 页）`);
  const large = pages.filter(page => page.length > reviewAt.characters || page.lines > reviewAt.lines
    || page.longest.lines > reviewAt.section);
  console.log(`长页（>${reviewAt.characters} 字符、>${reviewAt.lines} 行或相邻标题间 >${reviewAt.section} 行）：${large.length} 页`);
  for (const page of large.sort((a, b) => b.length - a.length)) {
    console.log(`  ${page.file}:${page.longest.line}  全页 ${page.length} 字符 / ${page.lines} 行，最长区段 ${page.longest.lines} 行`);
  }
  for (const key of ["line", "paragraph"] as const) {
    const label = key === "line" ? "单行" : "段落";
    const dense = pages.filter(page => page[key].locations.length);
    const total = dense.reduce((sum, page) => sum + page[key].locations.length, 0);
    console.log(`正文${label}估计超过 ${reviewAt[key]} 字符：${dense.length} 页 / ${total} 处。`);
    if (dense.length > 8) console.log("  按最长值列前 8 页，指定文件可查看全部位置。");
    for (const page of dense.sort((a, b) => b[key].length - a[key].length).slice(0, 8)) {
      const { line, length, locations } = page[key];
      console.log(`  ${page.file}:${line}  最长 ${length} 字符，超出 ${locations.length} 处`);
    }
  }
}

function review(projectRoot: string, selected: string[]) {
  const files = collectProjectFiles({ projectRoot, selection: documentationLinks.options.files });
  const read = (file: string) => inspectPage(file, readFileSync(join(projectRoot, file), "utf8"));
  if (selected.length) {
    const available = new Set(files);
    for (const path of selected) {
      const file = relative(projectRoot, resolve(path)).replaceAll(sep, "/");
      if (!available.has(file)) throw new Error("文件不在文档审阅范围：" + path);
      const page = read(file);
      console.log(`${file}  全页 ${page.length} 字符 / ${page.lines} 行，最长区段 ${page.longest.lines} 行（第 ${page.longest.line} 行起）`);
      console.log(`  正文单行 >${reviewAt.line} 字符的行号：${page.line.locations.join("、") || "无"}`);
      console.log(`  正文段落 >${reviewAt.paragraph} 字符的起始行号：${page.paragraph.locations.join("、") || "无"}`);
    }
    return;
  }
  // 这些集合由专用工具发现，包括 Decision 示例数据。仍检查其中的链接。
  const pages = files.filter(file => !/^(changes|docs\/records\/decisions|examples\/decision\/sample decisions)\//.test(file))
    .map(read);
  const byFile = new Map(pages.map(page => [page.file, page]));
  const reached = new Set(entries);
  for (const file of reached) {
    for (const target of byFile.get(file)?.links ?? []) {
      if (byFile.has(target)) reached.add(target);
    }
  }

  console.log(`结构审阅（仅提示）：工作树 ${files.length} 页，扣除工具管理的集合后 ${pages.length} 页。`);
  reportLength("现行说明", pages.filter(page => !page.file.startsWith("docs/records/")));
  reportLength("项目记录", pages.filter(page => page.file.startsWith("docs/records/")));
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

if (import.meta.main) review(join(import.meta.dirname, ".."), process.argv.slice(2));
