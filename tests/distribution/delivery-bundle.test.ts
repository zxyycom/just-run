import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { chmod, lstat, mkdtemp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse, stringify } from "yaml";
import { bundle, collectBundle } from "../../plugins/delivery/bundle.ts";
import { extractArchive, extractDelivery } from "../../plugins/delivery/archive.ts";
import { main } from "../../plugins/delivery/install.ts";
import { installTree, verifyInstallation } from "../../plugins/delivery/managed.ts";
import { readSettingsDeclaration } from "../../plugins/declarations/settings.ts";
import { prepareNode } from "../../plugins/delivery/pnpm.ts";
import { marker } from "../../plugins/declarations/artifact.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { runRequest } from "../../plugins/local/requests.ts";
import { writeJRBuild } from "../support/delivery.ts";
import { projectWorkspace } from "../support/workspace.ts";

const source = "export default () => 'ok';\n";

async function fixture(options?: Parameters<typeof writeJRBuild>[1]) {
  const root = await mkdtemp(join(tmpdir(), "jr-bundle-test-"));
  const jr = join(root, "jr"), project = join(root, "project"), stage = join(root, "stage");
  await Promise.all([writeJRBuild(jr, options), mkdir(project), mkdir(stage)]);
  await writeFile(join(project, "jr.yaml"), 'name: sample\nversion: 1.2.3\nresources: [./words.json]\nexports:\n  actions:\n    hello: ./hello.mjs\n');
  await writeFile(join(project, "hello.mjs"), source);
  await writeFile(join(project, "words.json"), '{"apple":"苹果"}');
  await writeFile(join(project, "not-declared.txt"), "must not be copied");
  return { root, jr, directory: project, stage };
}

test("只收声明的项目文件和校验过的 JR，保留版本及无服务默认值", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await collectBundle(f.stage, f), { kind: "app", name: "sample", version: "1.2.3", dependencies: {} });
    assert.equal(await readFile(join(f.stage, "project", "words.json"), "utf8"), '{"apple":"苹果"}');
    assert.deepEqual(JSON.parse(await readFile(join(f.stage, "defaults", "deployment.json"), "utf8")), {});
    await assert.rejects(readFile(join(f.stage, "project", "not-declared.txt")), { code: "ENOENT" });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("应用身份不能借用源码目录名", async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.directory, "jr.yaml"), "version: 1.0.0\n");
    await assert.rejects(collectBundle(f.stage, f), /jr\.yaml.*name/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("随包安装器摘要正确但缺少能力标记或只有上一代读取能力时，拒绝打包且不留输出", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("app/jr.yaml", { name: "sample", version: "1.2.3" });
  const options = { jr: file("jr"), directory: file("app") };
  const out = file("app.install.mjs");
  for (const installer of [source, source + "\n// JR-DELIVERY-PROJECT-INPUTS-1\n"]) {
    await writeJRBuild(options.jr, { installer });
    await assert.rejects(bundle(out, options), /install\.mjs.*不兼容.*重新构建/);
    await assert.rejects(lstat(out), { code: "ENOENT" });
  }
});

test("构建记录和嵌套包可超过 1 MiB，原样交付且仍检查独立依赖", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  await writeJRBuild(options.jr);
  const report = (await readFile(file("jr/build.json"), "utf8")).padEnd(1024 * 1024 + 1);
  await put("jr/build.json", report);
  await put("app/jr.yaml", { name: "sample", version: "1.2.3", exports: { actions: { run: "./lib/run.mjs" } } });
  await put("app/lib/run.mjs", source);
  const pkg = { type: "module", note: "x".repeat(1024 * 1024) };
  const original = JSON.stringify(pkg, null, 2);
  await put("app/lib/package.json", original);
  await mkdir(file("stage"));
  await collectBundle(file("stage"), options);
  assert.equal(await readFile(file("stage/jr/build.json"), "utf8"), report);
  assert.equal(await readFile(file("stage/project/lib/package.json"), "utf8"), original);

  const out = file("invalid.mjs");
  await put("app/lib/package.json", JSON.stringify({ ...pkg, dependencies: { other: "1.0.0" } }, null, 2));
  await assert.rejects(bundle(out, options), /lib[/\\]package\.json.*独立依赖/);
  await assert.rejects(lstat(out), { code: "ENOENT" });
});

test("构建记录有重复键或 JSON 语法错误时不写包，诊断定位文件但不回显内容", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  await writeJRBuild(options.jr);
  await put("app/jr.yaml", { name: "sample", version: "1.2.3" });
  const report = await readFile(file("jr/build.json"), "utf8");
  // 第二个 files 位于 1 MiB 之后。若大报告跳过判重，后一个值会让摘要检查正常通过。
  const duplicate = '{"\\u0066iles":"private-value",'.padEnd(1024 * 1024) + report.slice(1);
  const out = file("invalid.mjs");
  for (const [text, reason] of [
    [duplicate, /重复键/],
    ["private-value", /有效.*JSON/],
  ] as const) {
    await put("jr/build.json", text);
    await assert.rejects(bundle(out, options), error => {
      assert(error instanceof Error);
      assert.match(error.message, /build\.json/);
      assert.match(error.message, reason);
      assert.doesNotMatch(error.message, /private-value/);
      return true;
    });
    await assert.rejects(lstat(out), { code: "ENOENT" });
  }
});

test("按声明收集子清单、请求和外置契约，不把命令名和 Schema 数据当作模块", async () => {
  const f = await fixture();
  try {
    const request = "run: {$input: {}}\n";
    const schema = JSON.stringify({ type: "object" });
    await writeFile(join(f.directory, "jr.yaml"), stringify({
      name: "sample", version: "1.2.3", plugins: { book: { module: "./book.yaml" } },
      exports: { cli: { read: { commands: { module: "$book.read" } } } },
    }));
    await writeFile(join(f.directory, "book.yaml"), stringify({
      exports: { actions: { read: {
        module: "read.yaml", schema: "input.json", resultSchema: { properties: { module: { const: "./data.mjs" } } },
      } } },
    }));
    await writeFile(join(f.directory, "read.yaml"), request);
    await writeFile(join(f.directory, "input.json"), schema);
    await collectBundle(f.stage, f);
    const delivered = join(f.stage, "project");
    const { refs } = await readAll(join(delivered, "jr.yaml"));
    assert.equal(refs.book, "./book.yaml");
    const book = await readAll(join(delivered, refs.book));
    assert.partialDeepStrictEqual(book.actions.read, { module: "read.yaml", schema: "input.json" });
    assert.equal(await readFile(join(delivered, "read.yaml"), "utf8"), request);
    assert.equal(await readFile(join(delivered, "input.json"), "utf8"), schema);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("应用与子项目去掉作者字段，保留合并得到的运行命令树", async () => {
  const f = await fixture();
  try {
    const authorOnly = { commands: { build: "./build.yaml" }, plugins: { compile: { module: "./tools.mjs", dev: true } } };
    const cli = { greet: { commands: { hello: "hello.mjs" } } };
    await mkdir(join(f.directory, "child"));
    await writeFile(join(f.directory, "child/jr.yaml"), JSON.stringify({ $merge: [authorOnly, { exports: { cli } }] }));
    await writeFile(join(f.directory, "child/hello.mjs"), "export default () => 42;");
    const file = join(f.directory, "jr.yaml");
    const app = { name: "sample", version: "1.2.3", plugins: { tool: "./child/jr.yaml" } };
    const original = JSON.stringify({ ...app, commands: authorOnly.commands, plugins: { ...app.plugins, ...authorOnly.plugins } });
    await writeFile(file, original);
    await collectBundle(f.stage, f);
    assert.equal(await readFile(file, "utf8"), original);
    assert.deepEqual(parse(await readFile(join(f.stage, "project/jr.yaml"), "utf8")), app);
    const delivered = await readAll(join(f.stage, "project/child/jr.yaml"));
    assert.deepEqual(delivered.doc, { plugins: {}, exports: { cli } });
    assert.equal(await readFile(join(f.stage, "project/child/hello.mjs"), "utf8"), "export default () => 42;");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("移除作者命令不因缩进撑大清单，子清单内联后超限则保留可用的旧归档", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  await writeJRBuild(options.jr);
  const app = { name: "sample", version: "1.2.3", commands: {}, extra: { commands: [1, 2], note: "" } };
  app.extra.note = "x".repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(app)));
  await put("app/jr.yaml", app);
  const out = file("app.install.mjs");
  await bundle(out, options);
  const original = await readFile(out);

  await put("app/jr.yaml", { name: app.name, version: app.version, plugins: { tool: "./tool.yml" } });
  // 合并得到的作者命令要移除，交付时展开后的 description 和保留的 defs 各占一份。
  const label = "文".repeat(175_000);
  const child = JSON.stringify({ defs: { label }, $merge: [{ commands: {} }, { description: "$/defs/label" }] });
  const tool = await put("app/tool.yml", child);
  assert.equal((await readAll(tool)).description, label);
  await assert.rejects(bundle(out, options), /project[/\\]tool\.yml.*1 MiB/);
  assert.equal(await readFile(tool, "utf8"), child);
  assert.deepEqual(await readFile(out), original);

  await mkdir(file("stage"));
  await extractArchive(out, file("stage"));
  const { doc } = await readAll(file("stage/project/jr.yaml"));
  assert.equal(doc.commands, undefined);
  assert.deepEqual(doc.extra, app.extra);
});

test("选入开发绑定后内联导出并保留 defs，交付清单展开超限则不发布", async t => {
  const { file, put } = await projectWorkspace(t);
  await writeJRBuild(file("jr"));
  await put("app/tool.yaml", { name: "tool" });
  const catalog = { ["x".repeat(8192)]: Array(900).fill(0) };
  const root = await put("app/jr.yaml", {
    name: "sample", version: "1.2.3", plugins: { tool: { module: "./tool.yaml", dev: true } },
    defs: { e: { catalog } }, exports: "$/defs/e",
  });
  assert.deepEqual((await readAll(root)).doc.exports, { catalog });
  const out = file("app.install.mjs");
  await assert.rejects(bundle(out, { jr: file("jr"), directory: file("app"), bindings: { tool: "include" } }),
    /project[/\\]jr\.yaml.*清单展开超限/);
  await assert.rejects(lstat(out), { code: "ENOENT" });
});

test("按根别名选入开发绑定，子项目独立默认排除且不复制未使用实现", async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.directory, "child"));
    const file = join(f.directory, "jr.yaml");
    const original = JSON.stringify({ name: "sample", version: "1.2.3", plugins: {
      tool: { module: "./tool.mjs", dev: true }, child: "./child/jr.yaml",
    } });
    await writeFile(file, original);
    await writeFile(join(f.directory, "tool.mjs"), "export default () => 42;\n");
    await writeFile(join(f.directory, "child/jr.yaml"), JSON.stringify({ plugins: {
      hidden: { module: "./hidden.mjs", dev: true },
    } }));
    await writeFile(join(f.directory, "child/hidden.mjs"), "export default () => 99;\n");
    await collectBundle(f.stage, f);
    const root = await readAll(join(f.stage, "project/jr.yaml"));
    const child = await readAll(join(f.stage, "project/child/jr.yaml"));
    assert.equal(root.plugins.tool, undefined);
    assert.equal(child.plugins.hidden, undefined);
    await assert.rejects(readFile(join(f.stage, "project/tool.mjs")), { code: "ENOENT" });
    await assert.rejects(readFile(join(f.stage, "project/child/hidden.mjs")), { code: "ENOENT" });
    assert.equal(await readFile(file, "utf8"), original);

    const selected = join(f.root, "selected");
    await mkdir(selected);
    await collectBundle(selected, { ...f, bindings: { tool: "include" } });
    const chosen = await readAll(join(selected, "project/jr.yaml"));
    assert.deepEqual(chosen.plugins.tool, { module: "./tool.mjs" });
    assert.equal(await readFile(join(selected, "project/tool.mjs"), "utf8"), "export default () => 42;\n");
    await assert.rejects(readFile(join(selected, "project/child/hidden.mjs")), { code: "ENOENT" });
    const invalid = join(f.root, "invalid");
    await mkdir(invalid);
    await assert.rejects(collectBundle(invalid, { ...f, bindings: { missing: "include" } }), /bindings\.missing/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("交付入口不能继续调用被排除的开发绑定，显式选入时保留调用", async () => {
  const f = await fixture();
  try {
    const plugins = { tool: { module: "./tool.mjs", dev: true } };
    const file = join(f.directory, "jr.yaml");
    await writeFile(join(f.directory, "tool.mjs"), source);
    await writeFile(join(f.directory, "run.yaml"), "run: {$tool: {}}\n");
    await writeFile(file, stringify({ name: "sample", version: "1.2.3", plugins, defaultAction: "tool" }));
    await assert.rejects(bundle(join(f.root, "invalid.mjs"), { ...f, bindings: { tool: "include" } }),
      /defaultAction.*tool.*公开动作/);
    for (const entry of [
      { exports: { cli: { run: { call: "$tool", help: "工具" } } } },
      { defaultAction: "run", exports: { actions: { run: "./run.yaml" } } },
    ]) {
      await writeFile(file, stringify({ name: "sample", version: "1.2.3", plugins, resources: ["run.yaml"], ...entry }));
      await assert.rejects(bundle(join(f.root, "invalid.mjs"), f), /bindings\.tool.*include/);
    }
    await collectBundle(f.stage, { ...f, bindings: { tool: "include" } });
    assert.equal(await readFile(join(f.stage, "project/run.yaml"), "utf8"), "run: {$tool: {}}\n");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("随插件清单收集独立的设置 Schema", async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.directory, "tool"));
    await writeFile(join(f.directory, "jr.yaml"), "name: sample\nversion: 1.2.3\nplugins: {tool: ./tool/jr.yaml}\n");
    await writeFile(join(f.directory, "tool", "jr.yaml"), "settings: {id: tool, schema: options.json}\n");
    await writeFile(join(f.directory, "tool", "options.json"), JSON.stringify({
      type: "object", properties: { path: { type: "string" } },
    }));
    const source = await readAll(join(f.directory, "tool", "jr.yaml"));
    await collectBundle(f.stage, f);
    const installed = await readAll(join(f.stage, "project", "tool", "jr.yaml"));
    assert.deepEqual(readSettingsDeclaration(installed.settings!), readSettingsDeclaration(source.settings!));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("清单投影不能借用作者目录：缺少数据文件时停止，列入资源后可搬移", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  await writeJRBuild(options.jr);
  const manifest = { commands: {}, settings: "./options.json#/settings" };
  const settings = { id: "tool", fields: { quality: 81 } };
  const data = JSON.stringify({ settings });
  await put("app/jr.yaml", { name: "sample", version: "1.2.3", plugins: { tool: "./tool/jr.yaml" } });
  await put("app/tool/jr.yaml", manifest);
  await put("app/tool/options.json", data);
  const out = file("app.mjs");
  await assert.rejects(bundle(out, options), error => {
    assert(error instanceof Error);
    assert.match(error.message, /tool[/\\]jr\.yaml/);
    assert.match(error.message, /options\.json/);
    assert.match(error.message, /resources/);
    return true;
  });
  await assert.rejects(lstat(out), { code: "ENOENT" });

  await put("app/tool/jr.yaml", { ...manifest, resources: ["options.json"] });
  await bundle(out, options);
  await rename(options.directory, file("retired"));
  await mkdir(file("stage"));
  await extractArchive(out, file("stage"));
  assert.equal(await readFile(file("stage/project/tool/options.json"), "utf8"), data);
  const installed = await readAll(file("stage/project/tool/jr.yaml"));
  assert.equal(installed.doc.commands, undefined);
  assert.deepEqual(installed.settings?.value, settings);
});

test("根清单未改写，公开动作引用子清单中被移除的作者命令时仍拒绝打包", async t => {
  const { file, put } = await projectWorkspace(t);
  await writeJRBuild(file("jr"));
  await put("app/sub.yaml", { commands: { check: "./check.yaml" } });
  await put("app/check.yaml", "run: {$input: {}}");
  const root = await put("app/jr.yaml", {
    name: "sample", version: "1.2.3", plugins: { tool: "./sub.yaml" }, resources: ["sub.yaml"],
    exports: { actions: { check: "./sub.yaml#/commands/check" } },
  });
  assert.equal((await readAll(root)).actions.check, "./check.yaml");
  const out = file("app.install.mjs");
  await assert.rejects(bundle(out, { jr: file("jr"), directory: file("app") }),
    /project[/\\]jr\.yaml.*sub\.yaml.*引用不存在.*#\/commands\/check/);
  await assert.rejects(lstat(out), { code: "ENOENT" });
});

test("子清单内联后引用仍能展开，但根动作的模块路径改变时拒绝打包", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  await writeJRBuild(options.jr);
  const root = await put("app/jr.yaml", {
    name: "demo", version: "1.0.0", plugins: { tool: "./child.yaml" },
    resources: ["child.yaml", "parts/entry.yaml"], exports: { actions: { echo: "./child.yaml#" } },
  });
  await put("app/child.yaml", { $ref: "./parts/entry.yaml" });
  await put("app/parts/echo.yaml", "run: {$input: {}}");
  const entry = {
    name: "tool", module: "./echo.yaml", resources: ["parts/entry.yaml"], exports: { actions: { echo: "$/module" } },
  };
  // 移除间接声明的作者命令会把 module 的声明位置从 parts/ 移到项目根。
  await put("app/parts/entry.yaml", { ...entry, commands: {} });
  const invoke = await put("invoke.yaml", "run: {$echo: {value: 42}}");
  assert.deepEqual(await runRequest(invoke, root, {}), { value: 42 });
  const out = file("app.install.mjs");
  await assert.rejects(bundle(out, options), error => {
    assert(error instanceof Error);
    assert.match(error.message, /project[/\\]jr\.yaml/);
    assert.match(error.message, /声明|引用/);
    assert.match(error.message, /改变|变化|变更|不一致/);
    return true;
  });
  await assert.rejects(lstat(out), { code: "ENOENT" });

  await put("app/parts/entry.yaml", entry);
  await bundle(out, options);
  await rename(options.directory, file("retired"));
  await mkdir(file("unpacked"));
  await extractDelivery(out, file("unpacked"));
  assert.deepEqual(await runRequest(invoke, file("unpacked/project/jr.yaml"), {}), { value: 42 });
});

test("子清单内联改变已挂载片段的调用目标时拒绝打包，未挂载的片段不阻断交付", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  await writeJRBuild(options.jr);
  const mountTool = (tool: string) => put("app/jr.yaml", {
    name: "demo", version: "1.0.0", plugins: { snips: "./snips.yaml", child: "./child.yaml" },
    resources: ["snips.yaml", "child.yaml", "parts/entry.yaml", "parts/echo.yaml"], exports: { cli: { tool } },
  });
  await put("app/snips.yaml", {
    plugins: { more: "./more.yaml" }, defs: { snippet: "./child.yaml#", stable: "more#/defs/forward" },
  });
  // 只有传递挂载才需要 forward 的请求文件。未挂载的定义不能要求收录其他目标。
  await put("app/more.yaml", { defs: { forward: { call: "./forward.yaml" }, unused: { call: "./missing.yaml" } } });
  await put("app/forward.yaml", "run: {$input: {}}");
  await put("app/child.yaml", { $ref: "./parts/entry.yaml" });
  await put("app/parts/entry.yaml", { call: "./echo.yaml", commands: { probe: "./echo.yaml" } });
  await put("app/parts/echo.yaml", "run: {$input: {}}");
  async function checkTool(root: string) {
    const tool = await commandTree(await readAll(root), "tool");
    // 有子命令时空参数只显示帮助，用 -- 调用片段本身的 call。
    const result = await runStructuredCommand(tool, ["--"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {});
  }

  // 移除作者命令会把 call 的声明位置从 parts/ 移到项目根，清单正文仍能展开。
  const root = await mountTool("snips#/defs/snippet");
  await checkTool(root);
  const out = file("app.install.mjs");
  await assert.rejects(bundle(out, options), { message: /snips\.yaml|defs[./]snippet/ });
  await assert.rejects(lstat(out), { code: "ENOENT" });

  await mountTool("snips#/defs/stable");
  await bundle(out, options);
  await rename(options.directory, file("retired"));
  await mkdir(file("unpacked"));
  await extractDelivery(out, file("unpacked"));
  await checkTool(file("unpacked/project/jr.yaml"));
});

test("拒绝损坏的 JR、资源目录中的现场数据、越界链接和命令目标", async () => {
  for (const mode of ["digest", "data", "link", "command"] as const) {
    const f = await fixture();
    try {
      if (mode === "digest") await writeFile(join(f.jr, "just-run.min.mjs"), "changed");
      if (mode === "data") {
        await mkdir(join(f.directory, "data"));
        await writeFile(join(f.directory, "data", "state.json"), "private");
        await writeFile(join(f.directory, "jr.yaml"), 'name: sample\nversion: 1.2.3\nresources: [./data]\n');
      }
      if (mode === "link") {
        await rm(join(f.directory, "words.json"));
        await symlink(join(f.jr, "install.mjs"), join(f.directory, "words.json"));
      }
      if (mode === "command") {
        await writeFile(join(f.directory, "jr.yaml"), stringify({
          name: "sample", version: "1.2.3", exports: { cli: { read: { call: "../outside.yaml" } } },
        }));
      }
      const errors = { digest: /摘要不符/, data: /现场配置/, link: /符号链接/, command: /outside\.yaml.*项目内相对路径/ };
      await assert.rejects(collectBundle(f.stage, f), errors[mode]);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});

test("清单未声明的发行锁条目不能进入交付包", async () => {
  const f = await fixture();
  try {
    const dictionary = {
      source: "./feed/jr.yaml", name: "dictionary", version: "1.0.0", platform: "default",
      artifacts: { "index.mjs": { url: "index.mjs", sha256: "a".repeat(64) } },
      exports: { actions: { lookup: "./index.mjs" } }, plugins: {},
    };
    await writeFile(join(f.directory, "jr.lock"), JSON.stringify({ plugins: { dictionary } }));
    await assert.rejects(collectBundle(f.stage, f), /未声明或冲突的发行依赖 dictionary/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("快照只替代同名插件声明；移走对象形式插件的原发行清单仍能打包", async t => {
  await projectWorkspace(t);
  const f = await fixture();
  try {
    const feed = join(f.directory, "feed"), file = join(f.directory, "jr.yaml");
    await mkdir(feed);
    const provider = "export default () => 'locked';\n";
    await writeFile(join(feed, "lookup.mjs"), provider);
    await writeFile(join(feed, "jr.yaml"), JSON.stringify({
      name: "dictionary", version: "1.0.0", exports: { actions: { lookup: "./lookup.mjs" } },
      artifacts: { default: { "lookup.mjs": { url: "lookup.mjs", sha256: hash("sha256", provider) } } },
    }));
    const options = { module: "literal", locales: ["en", "zh"] };
    await writeFile(file, JSON.stringify({
      name: "sample", version: "1.2.3", plugins: { dictionary: { module: "./feed/jr.yaml", options } },
      exports: { actions: { dictionary: "./hello.mjs" } },
    }));
    await manageDependencies("install", {}, file);
    assert.equal(parse(await readFile(file, "utf8")).plugins.dictionary.module, "./feed/jr.yaml");
    await rename(feed, join(f.root, "old-feed"));

    await collectBundle(f.stage, f);
    const target = join(f.stage, "project");
    const bundled = parse(await readFile(join(target, "jr.yaml"), "utf8"));
    const binding = bundled.plugins.dictionary;
    assert.deepEqual(binding.options, options);
    assert.match(binding.module, /^\.\/\.jr-releases\//);
    assert.equal(await readFile(join(target, dirname(binding.module), "lookup.mjs"), "utf8"), provider);
    assert.equal(await readFile(join(target, "hello.mjs"), "utf8"), await readFile(join(f.directory, "hello.mjs"), "utf8"));
    await assert.rejects(readFile(join(target, "feed", "jr.yaml")), { code: "ENOENT" });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("递归源码引用不接受没有根锁条目的发行清单", async () => {
  for (const key of ["artifacts", "versions"]) {
    const f = await fixture();
    try {
      const local = join(f.directory, "local");
      await mkdir(local);
      await writeFile(join(f.directory, "jr.yaml"), JSON.stringify({
        name: "sample", version: "1.2.3", plugins: { local: "./local/jr.yaml" },
      }));
      await writeFile(join(local, "jr.yaml"), JSON.stringify({ plugins: { dictionary: "./feed.yaml" } }));
      await writeFile(join(local, "feed.yaml"), JSON.stringify({ name: "dictionary", version: "1.0.0", [key]: {} }));
      await assert.rejects(collectBundle(f.stage, f), /feed\.yaml.*发行清单.*根项目.*锁/);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});

test("服务默认配置经现场校验：允许端口与数据声明，拒绝凭据", async () => {
  for (const invalid of [false, true]) {
    const f = await fixture();
    try {
      await writeFile(join(f.directory, "service.yaml"),
        "listen: 127.0.0.1:7310\nsite: [port, data]\n" + (invalid ? "auth: {token: private}\n" : ""));
      if (invalid) {
        await assert.rejects(collectBundle(f.stage, { ...f, config: "service.yaml" }), /只接受/);
      } else {
        await collectBundle(f.stage, { ...f, config: "service.yaml" });
        assert.deepEqual(JSON.parse(await readFile(join(f.stage, "defaults", "deployment.json"), "utf8")), { config: "service.yaml" });
        assert.match(await readFile(join(f.stage, "project", "service.yaml"), "utf8"), /7310/);
      }
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});

test("随版包准备核对锁、允许的配置及原件摘要", async () => {
  for (const kind of ["missing", "changed", "workspace", "source"] as const) {
    const f = await fixture();
    try {
      await writeFile(join(f.directory, "package.json"), JSON.stringify({ name: "sample", version: "1.2.3", dependencies: { "@example/library": "1.0.0" } }));
      const digest = "a".repeat(64);
      const spec = "file:.jr-bundled/" + digest + ".tgz";
      const overrides = { "sample@1.2.3>@example/library@1.0.0": spec.replace("file:", "file:./") };
      await writeFile(join(f.directory, "pnpm-lock.yaml"), stringify({
        lockfileVersion: "9.0", importers: { ".": { dependencies: { "@example/library": { specifier: spec, version: spec } } } },
        overrides,
        packages: {
          ["@example/library@" + spec]: {
            version: "1.0.0", resolution: { integrity: "sha512-" + hash("sha512", "wrong content", "base64"), tarball: spec },
          },
        },
      }));
      await writeFile(join(f.directory, "pnpm-workspace.yaml"), stringify({
        overrides: kind === "source" ? { "sample@1.2.3>@example/library@1.0.0": "file:../outside.tgz" } : overrides,
        ...(kind === "workspace" ? { packages: ["other"] } : {}),
      }));
      if (kind === "changed") {
        await mkdir(join(f.directory, ".jr-bundled"));
        await writeFile(join(f.directory, ".jr-bundled", digest + ".tgz"), "wrong content");
      }
      // 分支都在调用包管理器前决定，不需要 pnpm 或缓存。
      const pending = prepareNode(f.directory, f.stage);
      if (kind === "missing") await assert.rejects(pending, { code: "ENOENT" });
      else await assert.rejects(pending, { changed: /摘要不符/, workspace: /不支持其他工作区配置/, source: /覆盖只能引用/ }[kind]);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});

test("只取锁中仍在使用且明确声明的 tgz", async () => {
  const f = await fixture();
  try {
    const overrides = { "removed@1.0.0>library@1.0.0": "file:./.jr-bundled/" + "a".repeat(64) + ".tgz" };
    const lock = { lockfileVersion: "9.0", overrides, importers: { ".": {} } };
    await writeFile(join(f.directory, "package.json"), '{"name":"sample"}');
    await writeFile(join(f.directory, "pnpm-workspace.yaml"), stringify({ overrides }));
    const lockFile = join(f.directory, "pnpm-lock.yaml");
    await writeFile(lockFile, stringify(lock));
    const prepared = await prepareNode(f.directory, f.stage);
    assert.deepEqual([...prepared.tarballs], []);
    assert.deepEqual(parse(await readFile(join(f.stage, "pnpm-workspace.yaml"), "utf8")).overrides, overrides);

    const target = join(f.root, "invalid");
    await mkdir(target);
    await writeFile(lockFile, stringify({ ...lock, snapshots: { "parent@1.0.0": { dependencies: { tool: "file:tool.tgz" } } } }));
    await assert.rejects(prepareNode(f.directory, target), /tool：锁引用未声明的本地包/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("按明确包名省略可选依赖，配置必须与锁一致且锁不能保留已省略的可选边", async t => {
  const names = ["@example/optional", "provider"];
  const field = "ignoredOptionalDependencies";
  const cases = [
    { label: "通配符", config: ["@example/*"], locked: names, error: /pnpm-workspace.yaml ignoredOptionalDependencies：需要包名/ },
    { label: "非数组", config: "provider", locked: names, error: /pnpm-workspace.yaml ignoredOptionalDependencies：需要包名数组/ },
    { label: "锁中非数组", config: names, locked: null, error: /pnpm-lock.yaml ignoredOptionalDependencies：需要包名数组/ },
    { label: "名单等长但内容失配", config: names, locked: ["@example/unrelated", "provider"], error: /ignoredOptionalDependencies 与 pnpm-workspace.yaml 不符/ },
    { label: "仅锁有名单", config: undefined, locked: names, error: /ignoredOptionalDependencies 与 pnpm-workspace.yaml 不符/ },
    { label: "仅配置有名单", config: names, locked: undefined, error: /ignoredOptionalDependencies 与 pnpm-workspace.yaml 不符/ },
    { label: "根项目锁含已省略的边", config: names, locked: names, stale: "importer", error: /仍锁定了已忽略的 @example\/optional/ },
    { label: "传递包锁含已省略的边", config: names, locked: names, stale: "snapshot", error: /仍锁定了已忽略的 @example\/optional/ },
  ];
  for (const { label, config, locked, stale, error } of cases) {
    await t.test(label, async () => {
      const f = await fixture();
      try {
        await writeFile(join(f.directory, "package.json"), '{"name":"sample"}');
        if (config !== undefined) await writeFile(join(f.directory, "pnpm-workspace.yaml"), stringify({ [field]: config }));
        await writeFile(join(f.directory, "pnpm-lock.yaml"), stringify({
          lockfileVersion: "9.0", [field]: locked,
          importers: { ".": stale === "importer" ? {
            optionalDependencies: { "@example/optional": { specifier: "1.0.0", version: "1.0.0" } },
          } : {} },
          snapshots: stale === "snapshot" ? { "parent@1.0.0": { optionalDependencies: { "@example/optional": "1.0.0" } } } : undefined,
        }));
        await assert.rejects(prepareNode(f.directory, f.stage), error);
      } finally { await rm(f.root, { recursive: true, force: true }); }
    });
  }
});

test("只配置忽略名单也能省略本地可选包和被同名可选声明覆盖的依赖", async () => {
  const f = await fixture();
  try {
    const names = ["other", "@example/optional"];
    const workspace = { ignoredOptionalDependencies: names };
    const lock = stringify({ lockfileVersion: "9.0", importers: { ".": {} }, ignoredOptionalDependencies: [...names].reverse() });
    await writeFile(join(f.directory, "package.json"), JSON.stringify({
      name: "sample",
      dependencies: { "@example/optional": "file:./shadowed.tgz" },
      optionalDependencies: { "@example/optional": "file:" + join(f.directory, "omitted.tgz") },
    }));
    await writeFile(join(f.directory, "pnpm-lock.yaml"), lock);
    await writeFile(join(f.directory, "pnpm-workspace.yaml"), stringify(workspace));
    const prepared = await prepareNode(f.directory, f.stage);
    assert.deepEqual([...prepared.tarballs], []);
    assert.deepEqual(parse(await readFile(join(f.stage, "pnpm-workspace.yaml"), "utf8")), workspace);
    assert.equal(await readFile(join(f.stage, "pnpm-lock.yaml"), "utf8"), lock);
    assert.equal(JSON.parse(await readFile(join(f.stage, "package.json"), "utf8")).optionalDependencies["@example/optional"], "file:./omitted.tgz");
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("直接 tgz 不读外部、链接或与锁定摘要不符的项目文件", async t => {
  for (const kind of ["外部文件", "项目内链接文件", "链接目录", "摘要不符"] as const) {
    await t.test(kind, async () => {
      const f = await fixture();
      try {
        const internal = join(f.directory, "tool.tgz"), external = join(f.root, "tool.tgz");
        const location = kind === "外部文件" ? external : kind === "链接目录" ? join(f.directory, "alias", "tool.tgz") : internal;
        const locator = kind === "链接目录" ? "file:alias/tool.tgz" : "file:tool.tgz";
        const specifier = "file:" + location;
        await writeFile(external, "different file");
        if (kind === "项目内链接文件") {
          await writeFile(join(f.directory, "real.tgz"), "different file");
          await symlink("real.tgz", internal);
        } else if (kind === "链接目录") await symlink(f.root, join(f.directory, "alias"), "dir");
        else if (kind === "摘要不符") await writeFile(internal, "different file");
        await writeFile(join(f.directory, "package.json"), JSON.stringify({ dependencies: { tool: specifier } }));
        await writeFile(join(f.directory, "pnpm-lock.yaml"), stringify({
          lockfileVersion: "9.0", importers: { ".": { dependencies: { tool: { specifier, version: locator } } } },
          packages: { ["tool@" + locator]: { version: "1.0.0", resolution: { integrity: "sha512-" + hash("sha512", "locked file", "base64"), tarball: locator } } },
        }));
        const reason = {
          外部文件: /项目内普通 \.tgz/, 项目内链接文件: /符号链接/, 链接目录: /普通目录/, 摘要不符: /完整性与锁不符/,
        }[kind];
        await assert.rejects(prepareNode(f.directory, f.stage), reason);
      } finally { await rm(f.root, { recursive: true, force: true }); }
    });
  }
});

function jrEntry(identity: object) {
  const row = "//" + JSON.stringify({
    ...identity, entries: { "global-jr": { ...identity, name: "global-jr" } }, resources: [], children: [],
  }) + "\n";
  const length = String(Buffer.byteLength(row)).padStart(12, "0");
  return "export default 1;\n" + row + marker + length + length + "\n";
}

test("旧目录输入与旧入口描述仍能交付；应用的受管组件保留 JR 名称和版本", async () => {
  const entry = jrEntry({ project: "just-run", version: "0.2.0" });
  const f = await fixture({ entry });
  try {
    // @ts-expect-error 新代码只接受 directory；来自 JS 的双键输入也必须拒绝。
    await assert.rejects(collectBundle(f.stage, { jr: f.jr, project: f.directory, directory: f.directory }), /directory.*project/);
    // @ts-expect-error 旧项目配置只在读取边界兼容。
    const app = await collectBundle(f.stage, { project: f.directory, jr: f.jr });
    const installed = join(f.root, "installed");
    await installTree(f.stage, installed, app, false);
    const { files } = JSON.parse(await readFile(join(installed, "manifest.json"), "utf8"));
    assert.deepEqual(files["jr/just-run.min.mjs"].component, { name: "just-run", version: "0.2.0" });
    assert.equal(await readFile(join(installed, "jr/just-run.min.mjs"), "utf8"), entry);
    const jr = join(f.root, "only-jr");
    await mkdir(jr);
    assert.partialDeepStrictEqual(await collectBundle(jr, { jr: f.jr }), { kind: "jr", name: "just-run", version: "0.2.0" });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("未指定项目时生成纯 JR 单包，身份取自校验后的入口描述", async () => {
  const identity = { provider: "just-run", version: "0.2.0" };
  const entry = jrEntry(identity);
  const f = await fixture({ entry });
  try {
    if (process.platform !== "win32") await chmod(join(f.jr, "just-run.min.mjs"), 0o664);
    const out = join(f.root, "jr.install.mjs");
    assert.deepEqual(await bundle(out, { jr: f.jr }), { file: out, kind: "jr", name: "just-run", version: "0.2.0", dependencies: {} });
    const restored = join(f.root, "restored");
    await mkdir(restored);
    const local = await extractDelivery(out, restored);
    assert.deepEqual(local.identity, { kind: "jr", name: "just-run", version: "0.2.0" });
    assert.equal(local.target.platform, process.platform + "-" + process.arch);
    assert.equal(await readFile(join(restored, "just-run.min.mjs"), "utf8"), entry);
    if (process.platform !== "win32") {
      assert.equal((await stat(join(restored, "just-run.min.mjs"))).mode & 0o777, 0o644 & ~process.umask());
      assert.equal((await stat(join(f.jr, "just-run.min.mjs"))).mode & 0o777, 0o664);
    }
    await assert.rejects(readFile(join(restored, "project", "jr.yaml")), { code: "ENOENT" });
    await assert.rejects(readFile(join(restored, "build.json")), { code: "ENOENT" });
    const reportFile = join(f.jr, "build.json");
    const report = JSON.parse(await readFile(reportFile, "utf8"));
    const sql = "SELECT 1;";
    await writeFile(join(f.jr, "schema.sql"), sql);
    report.resources["schema.sql"] = { sha256: hash("sha256", sql) };
    await writeFile(reportFile, JSON.stringify({ ...report, deliveryPortable: true }));
    const portable = join(f.root, "portable-jr.mjs"), offline = join(f.root, "offline"), online = join(f.root, "online");
    await bundle(portable, { jr: f.jr });
    await main(["--from", portable, "--dir", offline]);
    const files = { ...report.files, ...report.resources };
    const artifacts = Object.fromEntries(Object.keys(files).map(file => [file, { ...files[file], url: "./" + file }]));
    const feed = join(f.jr, "jr.yaml");
    await writeFile(feed, JSON.stringify({
      name: "just-run", version: identity.version, deliveryPortable: true,
      exports: { cli: { jr: "./just-run.min.mjs" } }, artifacts: { default: artifacts },
    }));
    await main(["--source", feed, "--dir", online]);
    const installed = JSON.parse(await readFile(join(offline, "manifest.json"), "utf8"));
    assert.partialDeepStrictEqual(installed, { format: 2, platform: "any" });
    assert.deepEqual(JSON.parse(await readFile(join(online, "manifest.json"), "utf8")), installed);
    assert.equal(await readFile(join(online, "schema.sql"), "utf8"), sql);
    await assert.rejects(bundle(join(f.root, "invalid.mjs"), { jr: f.jr, config: "service.yaml" }), /--config 需要 --in/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

async function packApp(f: Awaited<ReturnType<typeof fixture>>, label: string, project: object) {
  const out = join(f.root, label + ".mjs");
  await writeFile(join(f.directory, "jr.yaml"), stringify(project));
  await bundle(out, f);
  return out;
}

test("应用可移植声明贯穿打包，普通文本不受文件名限制，但原生制品优先", async () => {
  const f = await fixture();
  try {
    const resources = ["schema.sql", "schema.txt", "schema", "schema.jr-future"];
    const sql = Buffer.from("SELECT 1;");
    for (const name of resources) await writeFile(join(f.directory, name), sql);
    const project = { name: "sample", version: "1.2.3", resources };
    const declared = { ...project, deliveryPortable: true };
    async function platform(label: string, doc: object) {
      const out = await packApp(f, label, doc), stage = join(f.root, label);
      await mkdir(stage);
      return (await extractDelivery(out, stage)).target.platform;
    }
    const local = process.platform + "-" + process.arch;
    const report = join(f.jr, "build.json");
    const build = JSON.parse(await readFile(report, "utf8"));
    assert.equal(await platform("undeclared-jr", declared), local);
    await writeFile(report, JSON.stringify({ ...build, deliveryPortable: true }));
    assert.equal(await platform("undeclared-app", project), local);
    const archive = await packApp(f, "portable", declared);
    await main(["--from", archive, "--dir", f.stage]);
    const installed = JSON.parse(await readFile(join(f.stage, "manifest.json"), "utf8"));
    assert.partialDeepStrictEqual(installed, { format: 2, platform: "any" });
    for (const name of resources) assert.deepEqual(await readFile(join(f.stage, "project", name)), sql, name);

    await writeFile(join(f.directory, "tool.yaml"), "$merge: [{deliveryPortable: false}]\n");
    assert.equal(await platform("restricted-plugin", { ...declared, plugins: { tool: "./tool.yaml" } }), local);
    await writeFile(join(f.directory, "native.node"), "native");
    assert.equal(await platform("restricted", { ...declared, resources: [...resources, "native.node"] }), local);
    const native = "clients/worker.mjs";
    await mkdir(join(f.jr, "clients"));
    const bytes = Buffer.from("\x7fELF");
    await writeFile(join(f.jr, native), bytes);
    build.resources[native] = { sha256: hash("sha256", bytes) };
    await writeFile(report, JSON.stringify({ ...build, deliveryPortable: true }));
    assert.equal(await platform("restricted-jr", declared), local);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("同名坏样本只验摘要；改名子清单兼作资源时仍记录组件并限制平台", async () => {
  const f = await fixture({ portable: true });
  try {
    const project = { name: "sample", version: "1.2.3", deliveryPortable: true, resources: ["fixtures"] };
    const dir = join(f.directory, "fixtures"), component = { name: "dictionary", version: "2.0.0" };
    await mkdir(dir);
    await writeFile(join(dir, "jr.yaml"), "error: [");
    await writeFile(join(dir, "package.json"), "not a manifest");
    await writeFile(join(dir, "tool.yaml"), stringify({ ...component, deliveryPortable: false }));
    const samples = await packApp(f, "samples", project);
    await main(["--from", samples, "--dir", f.stage]);
    const manifest = join(f.stage, "manifest.json");
    const first = JSON.parse(await readFile(manifest, "utf8"));
    assert.partialDeepStrictEqual(first, { format: 2, platform: "any" });
    assert.equal(first.files["project/fixtures/jr.yaml"].hash, hash("sha256", "error: ["));
    assert.equal(first.files["project/fixtures/package.json"].hash, hash("sha256", "not a manifest"));
    assert.equal(first.files["project/fixtures/tool.yaml"].component, undefined);

    const active = await packApp(f, "active", { ...project, plugins: { tool: "./fixtures/tool.yaml" } });
    await main(["--from", active, "--dir", f.stage, "--upgrade"]);
    const next = JSON.parse(await readFile(manifest, "utf8"));
    assert.partialDeepStrictEqual(next, { format: 1, platform: process.platform + "-" + process.arch });
    assert.deepEqual(next.files["project/fixtures/tool.yaml"].component, component);
    await assert.rejects(packApp(f, "invalid", { ...project, plugins: { tool: "./fixtures/jr.yaml" } }), /解析.*fixtures[/\\]jr\.yaml/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("资源兼作运行入口时检查静态导入的包边界，冲突升级不改变旧版", async () => {
  const f = await fixture({ portable: true });
  try {
    const project = { name: "sample", version: "1.2.3", deliveryPortable: true, resources: ["tools"] };
    const dir = join(f.directory, "tools"), pkg = "project/tools/lib/package.json";
    const component = { name: "helper", version: "1.0.0" };
    await mkdir(join(dir, "lib"), { recursive: true });
    await writeFile(join(dir, "entry.mjs"), 'export { default } from "./lib/action.mjs";\n');
    await writeFile(join(dir, "lib/action.mjs"), source);
    await writeFile(join(dir, "lib/package.json"), JSON.stringify({ ...component, os: [process.platform] }));
    const samples = await packApp(f, "samples", project);
    await main(["--from", samples, "--dir", f.stage]);
    const file = join(f.stage, "manifest.json");
    const first = JSON.parse(await readFile(file, "utf8"));
    assert.partialDeepStrictEqual(first, { format: 2, platform: "any" });
    assert.equal(first.files[pkg].component, undefined);

    const active = { ...project, exports: { actions: { run: "./tools/entry.mjs" } } };
    const archive = await packApp(f, "active", active);
    await main(["--from", archive, "--dir", f.stage, "--upgrade"]);
    const before = await readFile(file, "utf8"), installed = JSON.parse(before);
    assert.partialDeepStrictEqual(installed, { format: 1, platform: process.platform + "-" + process.arch });
    assert.deepEqual(installed.files[pkg].component, component);
    const conflict = JSON.stringify({ ...component, os: ["!" + process.platform] });
    await writeFile(join(dir, "lib/package.json"), conflict);
    const next = await packApp(f, "next", { ...active, version: "1.2.4" });
    const error = /tools\/lib\/package\.json.*os 与当前平台/;
    await assert.rejects(main(["--from", next, "--dir", f.stage, "--upgrade"]), error);
    assert.equal(await readFile(file, "utf8"), before);
    assert.deepEqual(await verifyInstallation(f.stage), installed.identity);

    // 文件和摘要一致时，启动仍须复核嵌套运行包的要求。
    await writeFile(join(f.stage, pkg), conflict);
    installed.files[pkg].hash = hash("sha256", conflict);
    await writeFile(file, JSON.stringify(installed));
    await assert.rejects(verifyInstallation(f.stage), error);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
