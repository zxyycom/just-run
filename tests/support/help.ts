import assert from "node:assert/strict";

// 只比较示例区的内容。命令行保留引号和参数顺序，输入对象按 JSON 值比较。
export function helpExamples(stdout: string): unknown[] {
  const lines = stdout.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === "示例：");
  assert(start >= 0, stdout);
  const examples: unknown[] = [];
  for (const line of lines.slice(start + 1)) {
    const value = line.trim();
    if (!value) break;
    examples.push(value.startsWith("{") ? JSON.parse(value) : value);
  }
  return examples;
}
