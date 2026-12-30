import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, rename, stat, symlink } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { object } from "@just-run/contracts/values";
import { parseJson, readJson } from "@just-run/dsl/document";
import { parse, stringify } from "yaml";
import { bundle, collectBundle } from "../../plugins/delivery/bundle.ts";
import { extractArchive, extractDelivery } from "../../plugins/delivery/archive.ts";
import { main } from "../../plugins/delivery/install.ts";
import { installTree, verifyInstallation } from "../../plugins/delivery/managed.ts";
import { readSettingsDeclaration } from "../../plugins/declarations/settings.ts";
import { prepareNode } from "../../plugins/delivery/pnpm.ts";
import { marker } from "../../plugins/declarations/artifact.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { runRequest } from "../../plugins/local/requests.ts";
import { writeJRBuild } from "../support/delivery.ts";
import { projectWorkspace } from "../support/workspace.ts";

const source = "export default () => 'tool';\n";
const app = { name: "sample", version: "1.2.3" };

async function application(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  const options = { directory: file("app"), jr: file("jr") };
  await writeJRBuild(options.jr, { portable: true });
  return { file, put, options };
}

test("应用身份不能借用源码目录名", async t => {
  const { file, put, options } = await application(t);
  await put("app/jr.yaml", { version: app.version });
  await assert.rejects(collectBundle(file("stage"), options), /jr\.yaml.*name/);
});

test("安装器虽有正确摘要，但只支持旧格式时拒绝打包且不留输出", async t => {
  const { file } = await projectWorkspace(t);
  const jr = file("jr");
  await writeJRBuild(jr, { installer: source + "// JR-DELIVERY-PROJECT-INPUTS-1\n" });
  const out = file("jr.install.mjs");
  await assert.rejects(bundle(out, { jr }), /install\.mjs.*不兼容.*重新构建/);
  await assert.rejects(lstat(out), { code: "ENOENT" });
});

test("构建记录和嵌套包可超过 1 MiB，原样交付且仍检查独立依赖", async t => {
  const { file, put, options } = await application(t);
  const report = (await readFile(file("jr/build.json"), "utf8")).padEnd(1024 * 1024 + 1);
  await put("jr/build.json", report);
  await put("app/jr.yaml", { ...app, exports: { actions: { run: "./lib/run.mjs" } } });
  await put("app/lib/run.mjs", source);
  const pkg = { type: "module", note: "x".repeat(1024 * 1024) };
  const original = JSON.stringify(pkg, null, 2);
  await put("app/lib/package.json", original);
  await collectBundle(file("stage"), options);
  assert.equal(await readFile(file("stage/jr/build.json"), "utf8"), report);
  assert.equal(await readFile(file("stage/project/lib/package.json"), "utf8"), original);

  const out = file("invalid.mjs");
  await put("app/lib/package.json", JSON.stringify({ ...pkg, dependencies: { other: "1.0.0" } }, null, 2));
  await assert.rejects(bundle(out, options), /lib[/\\]package\.json.*独立依赖/);
  await assert.rejects(lstat(out), { code: "ENOENT" });
});

test("构建记录有重复键或 JSON 语法错误时不写包，诊断定位文件但不回显内容", async t => {
  const { file, put, options } = await application(t);
  await put("app/jr.yaml", app);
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

test("按声明收集子项目请求和外置契约，不把命令名、Schema 数据或旁文件当模块", async t => {
  const { file, put, options } = await application(t);
  const request = "run: {$input: {}}";
  const schema = { type: "object" };
  const settings = { id: "book", schema: { properties: { path: { type: "string" } } } };
  await put("app/jr.yaml", {
    ...app, plugins: { book: { module: "./book/reader.yaml" } },
    exports: { cli: { read: { commands: { module: "$book.read" } } } },
  });
  await put("app/book/reader.yaml", {
    settings: { id: settings.id, schema: "options.json" },
    exports: { actions: { read: {
      module: "read.yaml", schema: "input.json", resultSchema: { properties: { module: { const: "./data.mjs" } } },
    } } },
  });
  await put("app/book/read.yaml", request);
  await put("app/book/input.json", schema);
  await put("app/book/options.json", settings.schema);
  await put("app/book/local.txt", "not declared");

  const result = await collectBundle(file("stage"), options);
  assert.deepEqual(result, { kind: "app", ...app, dependencies: {} });
  await rename(options.directory, file("retired"));
  const project = await readAll(file("stage/project/jr.yaml"));
  assert.equal(project.refs.book, "./book/reader.yaml");
  const book = await readAll(file("stage/project/book/reader.yaml"));
  assert.partialDeepStrictEqual(book.actions.read, { module: "read.yaml", schema: "input.json" });
  assert(book.settings);
  assert.deepEqual(readSettingsDeclaration(book.settings), settings);
  assert.equal(await readFile(file("stage/project/book/read.yaml"), "utf8"), request);
  assert.equal(await readFile(file("stage/project/book/input.json"), "utf8"), JSON.stringify(schema));
  await assert.rejects(lstat(file("stage/project/book/local.txt")), { code: "ENOENT" });
  assert.deepEqual(await readJson(file("stage/defaults/deployment.json")), {});
});

test("移除作者命令不因缩进撑大清单，子清单内联后超限则保留可用的旧归档", async t => {
  const { file, put, options } = await application(t);
  const originalApp = { ...app, commands: {}, extra: { commands: [1, 2], note: "" } };
  originalApp.extra.note = "x".repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(originalApp)));
  await put("app/jr.yaml", originalApp);
  const out = file("app.install.mjs");
  await bundle(out, options);
  const original = await readFile(out);

  await put("app/jr.yaml", { ...app, plugins: { tool: "./tool.yml" } });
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
  assert.deepEqual(doc.extra, originalApp.extra);
});

test("根别名显式选入也不交付同名子绑定，移除合并的作者命令不影响运行命令", async t => {
  const { file, put, options } = await application(t);
  const commands = { build: "./build.yaml" };
  const tool = { module: "./tool.mjs", dev: true };
  const root = { ...app, commands, plugins: { tool, child: "./child/jr.yaml" } };
  const cli = { greet: { commands: { hello: "hello.yaml" } } };
  await put("app/jr.yaml", root);
  await put("app/tool.mjs", source);
  await put("app/child/jr.yaml", { $merge: [{ commands, plugins: { tool } }, { exports: { cli } }] });
  await put("app/child/tool.mjs", "export default () => 'child';");
  await put("app/child/hello.yaml", "run: {$input: {}}");

  await collectBundle(file("default"), options);
  assert.deepEqual((await readAll(file("default/project/jr.yaml"))).doc, {
    ...app, plugins: { child: "./child/jr.yaml" },
  });
  await assert.rejects(lstat(file("default/project/tool.mjs")), { code: "ENOENT" });

  await collectBundle(file("chosen"), { ...options, bindings: { tool: "include" } });
  const selected = await readAll(file("chosen/project/jr.yaml"));
  assert.deepEqual(selected.plugins.tool, { module: "./tool.mjs" });
  assert.equal(await readFile(file("chosen/project/tool.mjs"), "utf8"), source);
  const child = await readAll(file("chosen/project/child/jr.yaml"));
  assert.deepEqual(child.doc, { plugins: {}, exports: { cli } });
  assert.equal(await readFile(file("chosen/project/child/hello.yaml"), "utf8"), "run: {$input: {}}");
  await assert.rejects(lstat(file("chosen/project/child/tool.mjs")), { code: "ENOENT" });
  await assert.rejects(collectBundle(file("invalid"), { ...options, bindings: { missing: "include" } }), /bindings\.missing/);
  assert.equal(await readFile(file("app/jr.yaml"), "utf8"), JSON.stringify(root));
});

test("交付入口不能调用被排除的开发绑定，选入也不等于公开", async t => {
  const { file, put, options } = await application(t);
  const project = { ...app, plugins: { tool: { module: "./tool.mjs", dev: true } } };
  await put("app/tool.mjs", source);
  await put("app/run.yaml", "run: {$tool: {}}");
  await put("app/jr.yaml", { ...project, defaultAction: "tool" });
  await assert.rejects(collectBundle(file("private"), { ...options, bindings: { tool: "include" } }),
    /defaultAction.*tool.*公开动作/);
  await put("app/jr.yaml", { ...project, exports: { cli: { run: { call: "$tool" } } } });
  await assert.rejects(collectBundle(file("cli"), options), /bindings\.tool.*include/);
  await put("app/jr.yaml", { ...project, exports: { actions: { run: "./run.yaml" } } });
  await assert.rejects(collectBundle(file("request"), options), /bindings\.tool.*include/);
  await collectBundle(file("included"), { ...options, bindings: { tool: "include" } });
  assert.equal(await readFile(file("included/project/run.yaml"), "utf8"), "run: {$tool: {}}");
});

test("清单投影不能借用作者目录：缺少数据文件时停止，列入资源后可搬移", async t => {
  const { file, put, options } = await application(t);
  const manifest = { commands: {}, settings: "./options.json#/settings" };
  const settings = { id: "tool", fields: { quality: 81 } };
  const data = JSON.stringify({ settings });
  await put("app/jr.yaml", { ...app, plugins: { tool: "./tool/jr.yaml" } });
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

test("子清单内联后引用仍能展开，但根动作的模块路径改变时拒绝打包", async t => {
  const { file, put, options } = await application(t);
  const root = await put("app/jr.yaml", {
    ...app, plugins: { tool: "./child.yaml" },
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
  const { file, put, options } = await application(t);
  const mountTool = (tool: string) => put("app/jr.yaml", {
    ...app, plugins: { snips: "./snips.yaml", child: "./child.yaml" },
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

test("拒绝把现场数据、符号链接或越界命令带入交付包", async t => {
  const { file, put, options } = await application(t);
  await put("app/data/state.json", "private");
  await put("app/jr.yaml", { ...app, resources: ["data"] });
  await assert.rejects(collectBundle(file("data"), options), /现场配置/);

  await symlink(file("jr/install.mjs"), file("app/link"));
  await put("app/jr.yaml", { ...app, resources: ["link"] });
  await assert.rejects(collectBundle(file("link"), options), /符号链接/);

  await put("app/jr.yaml", { ...app, exports: { cli: { read: { call: "../outside.yaml" } } } });
  await assert.rejects(collectBundle(file("command"), options), /outside\.yaml.*项目内相对路径/);
});

test("递归源码引用不接受没有根锁条目的发行清单", async t => {
  const { file, put, options } = await application(t);
  await put("app/jr.yaml", { ...app, plugins: { local: "./local/jr.yaml" } });
  await put("app/local/jr.yaml", { plugins: { dictionary: "./feed.yaml" } });
  for (const key of ["artifacts", "versions"]) {
    await put("app/local/feed.yaml", { name: "dictionary", version: "1.0.0", [key]: {} });
    await assert.rejects(collectBundle(file(key), options), /feed\.yaml.*发行清单.*根项目.*锁/);
  }
});

test("服务默认配置经现场校验：允许端口与数据声明，拒绝凭据", async t => {
  const { file, put, options } = await application(t);
  await put("app/jr.yaml", app);
  const config = { listen: "127.0.0.1:7310", site: ["port", "data"] };
  const input = { ...options, config: "service.yaml" };
  await put("app/service.yaml", config);
  await collectBundle(file("stage"), input);
  assert.deepEqual(await readJson(file("stage/defaults/deployment.json")), { config: input.config });
  assert.deepEqual(parse(await readFile(file("stage/project/service.yaml"), "utf8")), config);
  await put("app/service.yaml", { ...config, auth: { token: "private" } });
  await assert.rejects(collectBundle(file("invalid"), input), /只接受/);
});

test("随版包拒绝外部覆盖和额外配置；锁内完整性相符也要核对原件摘要", async t => {
  const { put, file } = await projectWorkspace(t);
  const path = ".jr-bundled/" + "a".repeat(64) + ".tgz";
  const spec = "file:" + path;
  const selector = "sample@1.2.3>@example/library@1.0.0";
  const overrides = { [selector]: "file:./" + path };
  const resolution = { integrity: "sha512-" + hash("sha512", "wrong content", "base64"), tarball: spec };
  await put("app/package.json", { ...app, dependencies: { "@example/library": "1.0.0" } });
  await put("app/pnpm-lock.yaml", {
    lockfileVersion: "9.0", overrides,
    importers: { ".": { dependencies: { "@example/library": { specifier: spec, version: spec } } } },
    packages: { ["@example/library@" + spec]: { version: "1.0.0", resolution } },
  });
  const workspace = "app/pnpm-workspace.yaml";
  await mkdir(file("stage"));
  await put(workspace, { overrides, packages: ["other"] });
  await assert.rejects(prepareNode(file("app"), file("stage")), /不支持其他工作区配置/);
  await put(workspace, { overrides: { [selector]: "file:../outside.tgz" } });
  await assert.rejects(prepareNode(file("app"), file("stage")), /覆盖只能引用/);
  await put(workspace, { overrides });
  await assert.rejects(prepareNode(file("app"), file("stage")), { code: "ENOENT", path: file("app/" + path) });
  await put("app/" + path, "wrong content");
  await mkdir(file("changed"));
  await assert.rejects(prepareNode(file("app"), file("changed")), /随版包摘要不符/);
  await assert.rejects(lstat(file("changed/" + path)), { code: "ENOENT" });
});

test("只取锁中仍在使用且明确声明的 tgz", async t => {
  const { file, put } = await projectWorkspace(t);
  const overrides = { "removed@1.0.0>library@1.0.0": "file:./.jr-bundled/" + "a".repeat(64) + ".tgz" };
  const lock = { lockfileVersion: "9.0", overrides, importers: { ".": {} } };
  await put("app/package.json", app);
  await put("app/pnpm-workspace.yaml", { overrides });
  await put("app/pnpm-lock.yaml", lock);
  await mkdir(file("stage"));
  const prepared = await prepareNode(file("app"), file("stage"));
  assert.deepEqual([...prepared.tarballs], []);
  assert.partialDeepStrictEqual(parse(await readFile(file("stage/pnpm-workspace.yaml"), "utf8")), { overrides });

  await mkdir(file("invalid"));
  await put("app/pnpm-lock.yaml", { ...lock, snapshots: { "parent@1.0.0": { dependencies: { tool: "file:tool.tgz" } } } });
  await assert.rejects(prepareNode(file("app"), file("invalid")), /tool：锁引用未声明的本地包/);
});

test("按明确包名省略可选依赖，配置必须与锁一致且锁不能保留已省略的可选边", async t => {
  const names = ["@example/optional", "provider"];
  const { file, put } = await projectWorkspace(t);
  await put("app/package.json", app);
  const lock = { lockfileVersion: "9.0", ignoredOptionalDependencies: names, importers: { ".": {} } };
  const stale = /仍锁定了已忽略的 @example\/optional/;
  const importer = { optionalDependencies: { "@example/optional": { specifier: "1.0.0", version: "1.0.0" } } };
  const snapshot = { optionalDependencies: { "@example/optional": "1.0.0" } };
  for (const [label, config, override, error] of [
    ["通配符", ["@example/*"], {}, /pnpm-workspace.yaml ignoredOptionalDependencies：需要包名/],
    ["等长失配", ["other", "provider"], {}, /ignoredOptionalDependencies 与 pnpm-workspace.yaml 不符/],
    ["根项目", names, { importers: { ".": importer } }, stale],
    ["传递包", names, { snapshots: { "parent@1.0.0": snapshot } }, stale],
  ] as const) {
    await t.test(label, async () => {
      await put("app/pnpm-workspace.yaml", { ignoredOptionalDependencies: config });
      await put("app/pnpm-lock.yaml", { ...lock, ...override });
      await mkdir(file(label));
      await assert.rejects(prepareNode(file("app"), file(label)), error);
    });
  }
});

test("省略本地可选包及被同名可选声明覆盖的依赖，名单顺序不影响锁", async t => {
  const { file, put } = await projectWorkspace(t);
  const names = ["other", "@example/optional"];
  const workspace = { ignoredOptionalDependencies: names };
  const lock = stringify({ lockfileVersion: "9.0", importers: { ".": {} }, ignoredOptionalDependencies: names.toReversed() });
  await put("app/package.json", {
    dependencies: { "@example/optional": "file:./shadowed.tgz" },
    optionalDependencies: { "@example/optional": "file:" + file("app/omitted.tgz") },
  });
  await put("app/pnpm-lock.yaml", lock);
  await put("app/pnpm-workspace.yaml", workspace);
  await mkdir(file("stage"));
  const prepared = await prepareNode(file("app"), file("stage"));
  assert.deepEqual([...prepared.tarballs], []);
  assert.deepEqual(parse(await readFile(file("stage/pnpm-workspace.yaml"), "utf8")), workspace);
  assert.equal(await readFile(file("stage/pnpm-lock.yaml"), "utf8"), lock);
  assert.partialDeepStrictEqual(await readJson(file("stage/package.json")), {
    optionalDependencies: { "@example/optional": "file:./omitted.tgz" },
  });
});

test("直接 tgz 拒绝外部、链接或与锁定摘要不符的项目文件", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("tool.tgz", "locked");
  await put("app/tool.tgz", "different");
  await symlink("tool.tgz", file("app/link.tgz"));
  await symlink(file("app"), file("app/alias"), "junction");
  for (const [name, path, reason] of [
    ["外部文件", "../tool.tgz", /项目内普通 \.tgz/],
    ["项目内链接文件", "link.tgz", /符号链接/],
    ["链接目录", "alias/tool.tgz", /普通目录/],
    ["摘要不符", "tool.tgz", /完整性与锁不符/],
  ] as const) {
    await t.test(name, async () => {
      const specifier = "file:" + file("app/" + path);
      const version = "file:" + path;
      const resolution = { integrity: "sha512-" + hash("sha512", "locked", "base64"), tarball: version };
      await put("app/package.json", { dependencies: { tool: specifier } });
      await put("app/pnpm-lock.yaml", {
        lockfileVersion: "9.0", importers: { ".": { dependencies: { tool: { specifier, version } } } },
        packages: { ["tool@" + version]: { version: "1.0.0", resolution } },
      });
      await mkdir(file(name));
      await assert.rejects(prepareNode(file("app"), file(name)), reason);
      assert.deepEqual(await readdir(file(name)), []);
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

test("旧目录输入与入口描述仍可交付，应用组件保留 JR 名称和版本", async t => {
  const { file, put } = await projectWorkspace(t);
  const jr = file("jr"), directory = file("app"), stage = file("stage");
  const entry = jrEntry({ project: "just-run", version: "0.2.0" });
  await writeJRBuild(jr, { entry });
  await put("app/jr.yaml", app);
  // @ts-expect-error 新代码只接受 directory；来自 JS 的双键输入也必须拒绝。
  await assert.rejects(collectBundle(stage, { jr, project: directory, directory }), /directory.*project/);
  // @ts-expect-error 旧项目配置只在读取边界兼容。
  const identity = await collectBundle(stage, { project: directory, jr });
  await installTree(stage, file("installed"), identity, false);
  assert.partialDeepStrictEqual(await readJson(file("installed/manifest.json")), {
    files: { "jr/just-run.min.mjs": { component: { name: "just-run", version: "0.2.0" } } },
  });
  assert.equal(await readFile(file("installed/jr/just-run.min.mjs"), "utf8"), entry);
});

test("纯 JR 单包身份取自校验过的入口，与同版发行源安装内容和权限一致", async t => {
  const { file, put } = await projectWorkspace(t);
  const jr = file("jr"), out = file("jr.install.mjs");
  const identity = { kind: "jr", name: "just-run", version: "0.2.0" };
  const entry = jrEntry({ provider: identity.name, version: identity.version });
  await writeJRBuild(jr, { entry, portable: true });
  const sourceEntry = file("jr/just-run.min.mjs");
  await chmod(sourceEntry, 0o664);
  const originalMode = (await stat(sourceEntry)).mode;
  const report = await readJson(file("jr/build.json"));
  assert(object(report) && object(report.files) && object(report.resources));
  const sql = "SELECT 1;";
  await put("jr/schema.sql", sql);
  report.resources["schema.sql"] = { sha256: hash("sha256", sql) };
  await put("jr/build.json", report);
  assert.deepEqual(await bundle(out, { jr }), { file: out, ...identity, dependencies: {} });
  await main(["--from", out, "--dir", file("offline")]);
  const files = { ...report.files, ...report.resources };
  const artifacts = Object.fromEntries(Object.entries(files).map(([name, item]) => {
    assert(object(item));
    return [name, { ...item, url: "./" + name }];
  }));
  const feed = await put("jr/jr.yaml", {
    name: identity.name, version: identity.version, deliveryPortable: true,
    exports: { cli: { jr: "./just-run.min.mjs" } }, artifacts: { default: artifacts },
  });
  await main(["--source", feed, "--dir", file("online")]);
  const installed = await readJson(file("offline/manifest.json"));
  assert.partialDeepStrictEqual(installed, { identity, format: 2, platform: "any" });
  assert.deepEqual(await readJson(file("online/manifest.json")), installed);
  assert.equal(await readFile(file("offline/just-run.min.mjs"), "utf8"), entry);
  assert.equal(await readFile(file("offline/schema.sql"), "utf8"), sql);
  assert.equal((await stat(sourceEntry)).mode, originalMode);
  await assert.rejects(lstat(file("offline/build.json")), { code: "ENOENT" });
  const invalid = file("invalid.mjs");
  await assert.rejects(bundle(invalid, { jr, config: "service.yaml" }), /--config 需要 --in/);
  await put("jr/just-run.min.mjs", jrEntry({ provider: identity.name, version: "0.2.1" }));
  await assert.rejects(bundle(invalid, { jr }), /JR 构建摘要不符/);
  await assert.rejects(lstat(invalid), { code: "ENOENT" });
});

test("JR 和应用须同时声明可移植，随包原生文件仍能否决通用", async t => {
  const { file, put } = await projectWorkspace(t);
  const options = { jr: file("jr"), directory: file("app") };
  const declared = { ...app, deliveryPortable: true };
  const local = process.platform + "-" + process.arch;
  async function platform(label: string) {
    const out = file(label + ".mjs");
    await bundle(out, options);
    await mkdir(file(label));
    return (await extractDelivery(out, file(label))).target.platform;
  }
  await writeJRBuild(options.jr);
  await put("app/jr.yaml", declared);
  assert.equal(await platform("undeclared-jr"), local);
  await writeJRBuild(options.jr, { portable: true });
  await put("app/jr.yaml", app);
  assert.equal(await platform("undeclared-app"), local);
  await put("app/tool.yaml", { $merge: [{ deliveryPortable: false }] });
  await put("app/jr.yaml", { ...declared, plugins: { tool: "./tool.yaml" } });
  assert.equal(await platform("restricted-plugin"), local);
  await put("app/jr.yaml", declared);
  const build = await readJson(file("jr/build.json"));
  assert(object(build) && object(build.resources));
  const native = "\x7fELF";
  await put("jr/clients/worker.mjs", native);
  build.resources["clients/worker.mjs"] = { sha256: hash("sha256", native) };
  await put("jr/build.json", build);
  assert.equal(await platform("native-jr"), local);
});

test("同名坏样本只验摘要；改名子清单兼作资源时仍记录组件并限制平台", async t => {
  const { file, put, options } = await application(t);
  const project = { ...app, deliveryPortable: true, resources: ["fixtures"] };
  const component = { name: "dictionary", version: "2.0.0" };
  await put("app/fixtures/jr.yaml", "error: [");
  await put("app/fixtures/package.json", "not a manifest");
  await put("app/fixtures/tool.yaml", { ...component, deliveryPortable: false });
  await put("app/fixtures/no-extension", "SELECT 1;");
  await put("app/jr.yaml", project);
  await bundle(file("samples.mjs"), options);
  const dest = file("installed");
  await main(["--from", file("samples.mjs"), "--dir", dest]);
  const manifest = file("installed/manifest.json");
  const first = await readJson(manifest);
  assert.partialDeepStrictEqual(first, {
    format: 2, platform: "any", files: {
      "project/fixtures/jr.yaml": { hash: hash("sha256", "error: [") },
      "project/fixtures/package.json": { hash: hash("sha256", "not a manifest") },
    },
  });
  assert(object(first) && object(first.files) && object(first.files["project/fixtures/tool.yaml"]));
  assert.equal(first.files["project/fixtures/tool.yaml"].component, undefined);
  assert.equal(await readFile(file("installed/project/fixtures/no-extension"), "utf8"), "SELECT 1;");

  await put("app/jr.yaml", { ...project, plugins: { tool: "./fixtures/tool.yaml" } });
  await bundle(file("active.mjs"), options);
  await main(["--from", file("active.mjs"), "--dir", dest, "--upgrade"]);
  assert.partialDeepStrictEqual(await readJson(manifest), {
    format: 1, platform: process.platform + "-" + process.arch, files: { "project/fixtures/tool.yaml": { component } },
  });
  await put("app/jr.yaml", { ...project, plugins: { tool: "./fixtures/jr.yaml" } });
  await assert.rejects(bundle(file("invalid.mjs"), options), /解析.*fixtures[/\\]jr\.yaml/);
});

test("资源兼作运行入口时检查静态导入的包边界，冲突升级不改变旧版", async t => {
  const { file, put, options } = await application(t);
  const project = { ...app, deliveryPortable: true, resources: ["tools"] };
  const pkg = "project/tools/lib/package.json";
  const component = { name: "helper", version: "1.0.0" };
  await put("app/tools/entry.mjs", 'export { default } from "./lib/action.mjs";');
  await put("app/tools/lib/action.mjs", source);
  await put("app/tools/lib/package.json", { ...component, os: [process.platform] });
  await put("app/jr.yaml", project);
  const dest = file("installed"), manifest = file("installed/manifest.json");
  await bundle(file("samples.mjs"), options);
  await main(["--from", file("samples.mjs"), "--dir", dest]);
  const first = await readJson(manifest);
  assert(object(first) && object(first.files) && object(first.files[pkg]));
  assert.partialDeepStrictEqual(first, { format: 2, platform: "any" });
  assert.equal(first.files[pkg].component, undefined);

  const active = { ...project, exports: { actions: { run: "./tools/entry.mjs" } } };
  await put("app/jr.yaml", active);
  await bundle(file("active.mjs"), options);
  await main(["--from", file("active.mjs"), "--dir", dest, "--upgrade"]);
  const before = await readFile(manifest, "utf8"), installed = parseJson(before);
  assert(object(installed) && object(installed.files) && object(installed.files[pkg]));
  assert.partialDeepStrictEqual(installed, { format: 1, platform: process.platform + "-" + process.arch });
  assert.deepEqual(installed.files[pkg].component, component);

  const conflict = JSON.stringify({ ...component, os: ["!" + process.platform] });
  await put("app/tools/lib/package.json", conflict);
  await put("app/jr.yaml", { ...active, version: "1.2.4" });
  await bundle(file("next.mjs"), options);
  const error = /tools\/lib\/package\.json.*os 与当前平台/;
  await assert.rejects(main(["--from", file("next.mjs"), "--dir", dest, "--upgrade"]), error);
  assert.equal(await readFile(manifest, "utf8"), before);
  assert.deepEqual(await verifyInstallation(dest), installed.identity);

  // 文件和摘要一致时，启动仍须复核嵌套运行包的要求。
  await put("installed/" + pkg, conflict);
  installed.files[pkg].hash = hash("sha256", conflict);
  await put("installed/manifest.json", installed);
  await assert.rejects(verifyInstallation(dest), error);
});
