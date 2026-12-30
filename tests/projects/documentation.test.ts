import assert from "node:assert/strict";
import { join, sep } from "node:path";
import { test } from "node:test";
import { inspectPage, review } from "../../plugins/extensions/document-review/review.ts";
import { runRequest } from "../../plugins/local/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

const limits = { characters: 8000, lines: 200, section: 40, line: 120, paragraph: 160 };

test("标题和表格可以导航，元数据、行内代码和围栏内的示例不引路", () => {
  const page = inspectPage("docs/guide.md", [
    "---", "description: '[引用](hidden.md)'", "---",
    "# [回到首页](../README.md)",
    "| [查看详情](more.md#详情) |",
    "`[示例](inline.md)`",
    "```md", "> 示例", "[伪链接](sample.md)", "```",
  ].join("\n"), limits);
  assert.deepEqual(page.links, new Set(["README.md", "docs/more.md"]));
});

test("从入口多跳可达正文，互链和范围外页面不能引入孤页", async t => {
  const { put } = await projectWorkspace(t);
  const entry = await put("README.md", "[导航](next.md) [范围外](outside.md)");
  const next = await put("next.md", "[正文](topic.md)");
  const topic = await put("topic.md", "# 正文");
  await put("outside.md", "[a](a.md)");
  const a = await put("a.md", "[b](b.md)");
  const b = await put("b.md", "[a](a.md)");
  const result = review({ files: [entry, next, topic, a, b], entries: [entry], limits });
  assert.deepEqual(result.unreachable, [a, b].map(path => path.replaceAll(sep, "/")));
});

test("核心插件按目录检查展开后的摘要和 README，不展开无关动作", async t => {
  const { put } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", {});
  await put("plugins/service/jr.yaml", {
    name: "service", description: "$/defs/usage", defs: { usage: 42 },
    exports: { actions: "$/defs/unused" },
  });
  await put("plugins/service/README.md", "# 服务");
  await put("plugins/service/remote/package.json", {});
  await put("plugins/service/remote/jr.yaml", { name: "channel", description: "$/defs/usage", defs: { usage: "传递消息" } });
  await put("plugins/service/remote/README.md", "# 通道");
  await put("plugins/client/jr.yaml", { name: "", description: "  " });
  await put("plugins/extensions/lib/package.json", {});
  await put("plugins/service/fixtures/package.json", {});
  await put("plugins/service/tests/jr.yaml", {});
  await put("plugins/service/benchmarks/jr.yaml", {});

  const repo = join(import.meta.dirname, "../..");
  const report = await runRequest(join(repo, "requests/docs.yaml"), join(repo, "jr.yaml"), { file: manifest, args: [] });
  assert(typeof report === "string");
  assert.match(report, /核心插件说明：共 3 个，待补 2 个/);
  assert.match(report, /plugins\/service：.*description/);
  assert.doesNotMatch(report, /plugins\/service：.*(?:name|README\.md)/);
  assert.match(report, /plugins\/client：.*name/);
  assert.match(report, /plugins\/client：.*description/);
  assert.match(report, /plugins\/client：.*README\.md/);
});
