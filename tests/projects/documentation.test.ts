import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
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
  const { put } = await projectWorkspace(t);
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

async function documentationWorkspace(t: TestContext) {
  const { join } = await import("node:path");
  const { runRequest } = await import("../../plugins/local/requests.ts");
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", {});
  const repo = join(import.meta.dirname, "../..");
  async function docs(...args: string[]) {
    const report = await runRequest(join(repo, "requests/docs.yaml"), join(repo, "jr.yaml"), { file: manifest, args });
    assert(typeof report === "string");
    return report;
  }
  return { file, put, docs };
}

test("核心插件按目录核对清单、摘要和 README，不要求公开动作或命令", async t => {
  const { file, put, docs } = await documentationWorkspace(t);
  const info = { name: "channel", description: "传递消息" };
  await put("plugins/service/jr.yaml", { description: "接收请求" });
  await put("plugins/service/README.md", "# 服务");
  await put("plugins/service/remote/package.json", info);
  await put("plugins/service/remote/README.md", "# 通道");
  await put("plugins/client/jr.yaml", { name: "", description: "  " });
  await put("plugins/extensions/lib/package.json", info);
  await put("plugins/extensions/lib/README.md", "# 库");
  await put("plugins/service/fixtures/package.json", {});
  await put("plugins/service/tests/jr.yaml", {});
  await put("plugins/service/benchmarks/jr.yaml", {});

  const report = await docs();
  assert.match(report, /核心插件说明：共 3 个，待补 3 个。/);
  assert.match(report, /plugins\/service：.*name/);
  assert.doesNotMatch(report, /plugins\/service：.*(?:description|README\.md)/);
  assert.match(report, /plugins\/service\/remote：.*jr\.yaml/);
  assert.match(report, /plugins\/client：.*name/);
  assert.match(report, /plugins\/client：.*description/);
  assert.match(report, /plugins\/client：.*README\.md/);

  // 占位符本身是非空字符串。应审阅展开值，不因没用到的动作引用而失败。
  const service = (description: unknown) => put("plugins/service/jr.yaml", {
    name: "service", description: "$/defs/usage", defs: { usage: description },
    exports: { actions: "$/defs/unused" },
  });
  await service(42);
  await put("plugins/service/remote/jr.yaml", { ...info, exports: {} });
  await put("plugins/client/jr.yaml", { name: "client", description: "发出请求" });
  await put("plugins/client/README.md", "# 客户端");
  const partial = await docs();
  assert.match(partial, /核心插件说明：共 3 个，待补 1 个。/);
  assert.match(partial, /plugins\/service：.*description/);
  assert.doesNotMatch(partial, /plugins\/service：.*name/);
  assert.match(await docs("--project", file("plugins/service/remote")), /核心插件说明：共 1 个，待补 0 个。/);
  await service("接收请求");
  assert.match(await docs(), /核心插件说明：共 3 个，待补 0 个。/);
});

test("原生客户端缺 jr.yaml 时仍按包根检查，不把其他 TOML 文件当作核心插件", async t => {
  const { file, put, docs } = await documentationWorkspace(t);
  await put("plugins/client-python/pyproject.toml", "[project]");
  await put("plugins/client-rust/Cargo.toml", "[package]");
  await put("plugins/client-python/README.md", "# Python");
  await put("plugins/client-rust/README.md", "# Rust");
  await put("plugins/client-python/examples/demo/pyproject.toml", "[project]");
  await put("plugins/client-rust/_resources/Cargo.toml", "[package]");
  await put("plugins/extensions/client-extra/Cargo.toml", "[package]");
  await put("plugins/third-party/pyproject.toml", "[project]");

  const missing = await docs();
  assert.match(missing, /插件阅读入口：共 2 个，缺失 0 个/);
  assert.match(missing, /核心插件说明：共 2 个，待补 2 个。/);
  assert.match(missing, /plugins\/client-python：缺 jr\.yaml/);
  assert.match(missing, /plugins\/client-rust：缺 jr\.yaml/);
  const single = await docs("--project", file("plugins/client-rust"));
  assert.match(single, /核心插件说明：共 1 个，待补 1 个。/);
  assert.match(single, /plugins\/client-rust：缺 jr\.yaml/);
  assert.doesNotMatch(single, /client-python/);

  await put("plugins/client-python/package.json", { name: "python" });
  await put("plugins/client-rust/jr.yaml", { name: "rust", description: "定位 Rust 包" });
  const mixed = await docs();
  assert.match(mixed, /核心插件说明：共 2 个，待补 1 个。/);
  assert.match(mixed, /plugins\/client-python：缺 jr\.yaml/);
});

test("仓库文档审阅能发现无页面的插件，双清单优先 JR，纯 Node 从 README 起读", async t => {
  const { file, put, docs } = await documentationWorkspace(t);
  await put("plugins/extensions/bare/jr.yaml", {});
  await put("plugins/lib/package.json", { name: "lib" });
  await put("plugins/legacy/jr.yaml", { resources: [], documentation: { status: "unknown" } });
  await put("examples/demo/jr.yaml", {});
  await put("plugins/lib/benchmarks/jr.yaml", {});
  await put("plugins/lib/examples/demo/package.json", { name: "demo" });
  const issues = (report: string) => report.split("\n")
    .filter(line => line.includes("文档入口：")).map(line => line.trim()).sort();
  const missing = "项目未提供可读文档入口：plugins/extensions/bare/jr.yaml";
  const unknown = "无法确认项目文档入口：plugins/legacy/jr.yaml";
  const empty = await docs();
  assert.match(empty, /插件阅读入口：共 3 个，缺失 2 个，无法确认 1 个。/);
  assert.deepEqual(issues(empty), [missing, unknown, "项目未提供可读文档入口：plugins/lib/package.json"].sort());

  await put("plugins/dual/package.json", { name: "dual" });
  await put("plugins/dual/jr.yaml", {
    name: "dual", description: "演示文档映射", resources: ["start.md"], documentation: { status: "mapped", entry: "start.md" },
  });
  // README 存在，但指定的阅读入口不是它；不能只检查文件存在。
  await put("plugins/dual/start.md", "[说明](README.md)");
  await put("plugins/dual/README.md", "# 使用说明");
  await put("plugins/lib/README.md", "[专题](topic.md)");
  const topic = await put("plugins/lib/topic.md", "[从样本复核](_resources/sample.md)");
  await put("plugins/lib/_resources/sample.md", "复核样本");
  // 供复制的清单不应让同目录的 README 自动成为入口。
  await put("plugins/lib/_resources/jr.yaml", {});
  await put("plugins/lib/_resources/README.md", "未引用的配套材料");
  const all = await docs();
  assert.match(all, /插件阅读入口：共 4 个，缺失 1 个，无法确认 1 个。/);
  assert.deepEqual(issues(all), [missing, unknown].sort());
  assert.match(all, /plugins\/dual：.*README\.md/);
  assert.match(all, /本次范围 6 页/);
  const single = await docs("--project", file("plugins/lib"));
  assert.deepEqual(issues(single), []);
  assert.match(single, /本次范围 4 页/);
  assert.match(single, /现行说明（2 页）/);
  for (const report of [all, single]) {
    assert.match(report, /配套资源（2 页）/);
    assert.match(report, /未发现 1 页/);
    assert.match(report, /^\s*plugins\/lib\/_resources\/README\.md$/m);
  }
  const detail = await docs(topic);
  assert.match(detail, /plugins\/lib\/topic\.md\s+全页/);
  assert.doesNotMatch(detail, /插件阅读入口|文档入口：|核心插件说明/);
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
  await artifact({ directory: file("author"), out: file("built") });
  await publishFeed({ directory: file("author"), dir: file("built"), feed: file("feed") });
  await rename(file("author"), file("source-unavailable"));
  await put("app/jr.yaml", { plugins: { review: "../feed/jr.yaml" } });
  const env = { ...process.env, JR_HOME: home, JR_INVOKED_AS: "global-jr", HOME: file("home"), USERPROFILE: file("home") };
  const jr = (...args: string[]) => execFileSync(process.execPath, [sourceLauncher, ...args], { cwd: file("app"), env, encoding: "utf8", timeout: 45_000 });
  jr("install", "--in", ".");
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
