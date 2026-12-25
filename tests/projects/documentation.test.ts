import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { inspectPage, review } from "../../plugins/extensions/document-review/review.ts";
import { projectWorkspace } from "../support/workspace.ts";

const limits = { characters: 8000, lines: 200, section: 40, line: 120, paragraph: 160 };

test("审阅按可见字符定位长行，软换行不能掩盖长段落", () => {
  const page = inspectPage("guide.md", [
    `- **[\`${"字".repeat(120)}\`](${"a".repeat(200)}.md)**`,
    `- \`${"字".repeat(120)}🙂\``,
    "1. " + "甲".repeat(79),
    "   " + "乙".repeat(80),
    "2. " + "丙".repeat(80),
    "   " + "丁".repeat(80),
  ].join("\r\n") + "\r\n\r\n", limits);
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
  ].join("\n"), limits);
  assert.deepEqual(page.links, new Set(["README.md", "docs/more.md"]));
  assert.deepEqual(page.longest, { line: 4, lines: 11 });
  assert.equal(page.line.length, "[语法](sample.md)".length);
  assert.deepEqual(page.paragraph.locations, []);
});

test("合成文件区分项目入口和全仓入口，不把互链孤页当入口", async t => {
  const { put, file } = await projectWorkspace(t);
  const root = await put("README.md", "[专题](plugin/topic.md)");
  const entry = await put("plugin/README.md", "[仓库](../README.md)");
  const topic = await put("plugin/topic.md", "四个字符");
  const a = await put("plugin/a.md", "[b](b.md)");
  const b = await put("plugin/b.md", "[a](a.md)");
  const files = [entry, topic, a, b];
  const global = review({ files: [root, ...files], entries: [root, entry], limits });
  assert.deepEqual(global.unreachable, [a, b]);
  const single = review({ files, entries: [entry], limits: { ...limits, characters: 3 } });
  assert.deepEqual(single.unreachable, [topic, a, b]);
  assert.equal(single.pages.find(page => page.file === topic)?.large, true);
  await put("plugin/README.md", "[中间页](next.md)");
  const next = await put("plugin/next.md", "[专题](topic.md)");
  assert.deepEqual(review({ files: [...files, next], entries: [entry], limits }).unreachable, [a, b]);
});

test("文档审阅插件可从隔离发行源安装并由另一个项目调用", { timeout: 120_000 }, async t => {
  const { cp, mkdir, rename } = await import("node:fs/promises");
  const { execFileSync } = await import("node:child_process");
  const { join } = await import("node:path");
  const { artifact } = await import("../../plugins/build/artifact.ts");
  const { publishFeed } = await import("../../plugins/build/release.ts");
  const { file, put, home } = await projectWorkspace(t);
  const source = join(import.meta.dirname, "../../plugins/extensions/document-review");
  await cp(source, file("author"), { recursive: true });
  await mkdir(file("app"));
  await artifact({ project: file("author"), out: file("built") });
  await publishFeed({ project: file("author"), dir: file("built"), feed: file("feed") });
  await rename(file("author"), file("source-unavailable"));
  await put("app/jr.yaml", { plugins: { review: "../feed/jr.yaml" } });
  const env = { ...process.env, JR_HOME: home, JR_INVOKED_AS: "global-jr", HOME: file("home"), USERPROFILE: file("home") };
  const cli = sourceLauncher;
  const jr = (...args: string[]) => execFileSync(process.execPath, [cli, ...args], { cwd: file("app"), env, encoding: "utf8", timeout: 45_000 });
  jr("install", "--project", ".");
  await put("app/README.md", "# 文档\n");
  await put("app/lost.md", "不可达\n");
  await put("app/review.yaml", { run: { "$review.review": {
    files: [file("app/README.md"), file("app/lost.md")], entries: [file("app/README.md")],
    limits: { ...limits, line: 2 },
  } } });
  assert.partialDeepStrictEqual(JSON.parse(jr("run", "review.yaml")), [{ result: {
    unreachable: [file("app/lost.md")], pages: [{ line: { locations: [] } }, { line: { locations: [1] } }],
  } }]);
});
