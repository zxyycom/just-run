// 只生成固定的排版节点，不解释 HTML、链接地址或外部图片。
// 换行使用真实文本节点，使 DOM Range 和持久化的 UTF-16 偏移共用一份正文。
export function renderText(root, markdown) {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  lines.forEach((line, index) => {
    if (index) root.append("\n");
    const heading = line.match(/^#{1,6}\s+/);
    const row = document.createElement("span");
    if (heading) row.className = "heading";
    const text = line.slice(heading?.[0].length ?? 0).replace(/^[-*+]\s+/, "• ");
    const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|!?\[([^\]]*)\]\([^)]*\)|\*([^*]+)\*/g;
    let offset = 0;
    for (const match of text.matchAll(pattern)) {
      const [token, bold, code, link, italic] = match;
      const part = document.createElement(bold ? "strong" : code ? "code" : italic ? "em" : "span");
      if (link !== undefined) part.className = "link";
      part.textContent = bold ?? code ?? link ?? italic;
      row.append(text.slice(offset, match.index), part);
      offset = match.index + token.length;
    }
    row.append(text.slice(offset));
    root.append(row);
  });
}

export function selectedText(root, range) {
  if (!root.contains(range.commonAncestorContainer) || !range.toString().trim()) return null;
  const lead = document.createRange();
  lead.selectNodeContents(root);
  lead.setEnd(range.startContainer, range.startOffset);
  const text = root.textContent;
  const start = lead.toString().length;
  const end = start + range.toString().length;
  return {
    type: "text", start, end, quote: text.slice(start, end),
    before: text.slice(Math.max(0, start - 24), start), after: text.slice(end, end + 24),
  };
}

// 同一句出现多次时，不能仅凭旧下标把评论转给另一处。
export function locateQuote(text, { start, end, quote, before, after }) {
  if (!quote) return null;
  const matchesContext = pos => text.endsWith(before, pos) && text.startsWith(after, pos + quote.length);
  const first = text.indexOf(quote);
  if (first < 0) return null;
  if (text.indexOf(quote, first + 1) < 0) return first;
  let found = text.slice(start, end) === quote && matchesContext(start) ? start : null;
  for (let pos = first; pos >= 0; pos = text.indexOf(quote, pos + 1)) {
    if (pos === found || !matchesContext(pos)) continue;
    if (found !== null) return null;
    found = pos;
  }
  return found;
}

export function quoteRange(root, annotation) {
  const start = locateQuote(root.textContent, annotation);
  if (start === null) return null;
  const end = start + annotation.quote.length;
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.length;
    if (offset <= start && start < next) range.setStart(node, start - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

export function pointAt({ left, top, width, height }, x, y) {
  const clamp = n => Math.max(0, Math.min(1, n));
  return { x: clamp((x - left) / width), y: clamp((y - top) / height) };
}

export function rectangle(a, b) {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}
