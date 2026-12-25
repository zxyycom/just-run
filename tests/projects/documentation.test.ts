import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectPage } from "../../scripts/docs.ts";

test("审阅按可见字符定位长行，软换行不能掩盖长段落", () => {
  const page = inspectPage("guide.md", [
    `- **[\`${"字".repeat(120)}\`](${"a".repeat(200)}.md)**`,
    `- \`${"字".repeat(120)}🙂\``,
    "1. " + "甲".repeat(79),
    "   " + "乙".repeat(80),
    "2. " + "丙".repeat(80),
    "   " + "丁".repeat(80),
  ].join("\r\n") + "\r\n\r\n");
  assert.equal(page.line.length, 121);
  assert.deepEqual(page.line.locations, [2]);
  assert.equal(page.paragraph.length, 161);
  assert.deepEqual(page.paragraph.locations, [5]);
  assert.equal(page.lines, 7);
});

test("标题和表格保留导航，元数据和示例中的伪链接不参与可达性判断", () => {
  const label = "字".repeat(200);
  const example = "[示例](not-a-page.md)" + label;
  const page = inspectPage("docs/guide.md", [
    "---", `description: "${example}"`, "---",
    `# [${label}](../README.md)`, "正文", "",
    "| 主题 |", "| --- |", `| [${label}](more.md#详情) |`, "",
    "> ~~~md", "> # 这不是标题", "> " + example, "> ~~~",
    "## 最后一步", "`[语法](sample.md)`",
    "```md", "> 示例", example, "```",
  ].join("\n"));
  assert.deepEqual(page.links, new Set(["README.md", "docs/more.md"]));
  assert.deepEqual(page.longest, { line: 4, lines: 11 });
  assert.equal(page.line.length, "[语法](sample.md)".length);
  assert.deepEqual(page.paragraph.locations, []);
});
