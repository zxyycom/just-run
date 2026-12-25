import { readFileSync } from "node:fs";
import { isAbsolute, posix, resolve, sep } from "node:path";

export type Limits = { characters: number; lines: number; section: number; line: number; paragraph: number };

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

export function inspectPage(file: string, source: string, reviewAt: Limits) {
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
  const length = [...text].length;
  return {
    file, directory, links, length, lines: lines.length, longest,
    large: length > reviewAt.characters || lines.length > reviewAt.lines || longest.lines > reviewAt.section,
    line: lineSize.result(), paragraph: paragraphSize.result(),
  };
}

function absolute(file: string) {
  if (!isAbsolute(file)) throw new Error("文档审阅需要绝对路径：" + file);
  return resolve(file).replaceAll(sep, "/");
}

// 只读取指定范围。沿已读页面的链接扩展入口集合，互链孤页不会自行成为入口。
export function review(input: { files: string[]; entries: string[]; limits: Limits }) {
  const files = [...new Set(input.files.map(absolute))];
  const reached = new Set(input.entries.map(absolute));
  const pages = files.map(file => {
    const page = inspectPage(file, readFileSync(file, "utf8"), input.limits);
    return { ...page, links: [...page.links] };
  });
  const byFile = new Map(pages.map(page => [page.file, page]));
  for (const file of reached) {
    for (const target of byFile.get(file)?.links ?? []) {
      if (byFile.has(target)) reached.add(target);
    }
  }
  return { pages, unreachable: files.filter(file => !reached.has(file)) };
}

export type ReviewResult = ReturnType<typeof review>;
