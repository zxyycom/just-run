const metadata = new Set([
  "description", "help", "examples", "example", "aliases", "alias", "options", "exclusive", "output", "call", "argv", "stopAtPositional",
]);

// 省略 commands 时，清单展开和命令分派必须认出同一组签名。
export function isInlineCommand(key: string) {
  return key !== "commands" && !metadata.has(key);
}

export function commandPath(signature: string, at: string) {
  const parts = signature.trim().split(/\s+/).filter(Boolean);
  const words = [];
  for (const literal of parts) {
    if (/^[<\[-]/.test(literal)) break;
    if (/[<>\[\]]/.test(literal)) throw new Error(at + "：无效命令 " + literal);
    words.push(literal);
  }
  return { words, syntax: parts.slice(words.length).join(" ") };
}
