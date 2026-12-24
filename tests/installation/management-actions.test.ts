import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { object } from "../../src/model.ts";
import { findProjectSource } from "../../src/install.ts";
import { add, install, link, pluginInfo, pluginList, projectInfo, projectList, remove, setup, unlink, update } from "../../plugins/just-run/project/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const cli = join(import.meta.dirname, "../../src/cli.ts");
const windows = process.platform === "win32";
const launcher = (home: string, name: string) => join(home, "bin", name + (windows ? ".cmd" : ""));

function globalCli(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", env: { ...process.env, JR_INVOKED_AS: "global-jr" },
  });
}

test("管理动作选择明确目标、返回可查询数据并保留全局隔离", async t => {
  const { file, home, put } = await projectWorkspace(t);
  await put("a/jr.yaml", { plugins: {} });
  await put("b/jr.yaml", { plugins: {} });
  await put("tool/jr.yaml", { name: "sample", exports: { actions: { echo: "./echo.mjs" }, cli: { hello: "./hello.mjs" } } });
  await put("tool/echo.mjs", "export default value => value;");
  await put("tool/hello.mjs", 'console.log("hello");');
  const target = file("tool"), project = file("a");
  await assert.rejects(add({ target }), /指定 project/);
  await assert.rejects(add({ target, project, global: true }), /互斥/);
  await assert.rejects(update({ global: true, targt: "sample" }), /targt/);
  await assert.rejects(install({ global: true, latest: true }), /latest/);
  assert.throws(() => setup({ apply: true, project }), /project/);
  assert.throws(() => setup({ apply: true, profle: file("profile") }), /profle/);
  const result = await add({ target: "file:" + target, project });
  assert(object(result) && Array.isArray(result.tools));
  assert.equal(result.file, file("a/jr.yaml"));
  assert(object(result.tools[0]));
  const alias = result.tools[0].alias;
  assert.equal(alias, "sample");
  const info = await projectInfo({ project, name: alias });
  assert(object(info) && "alias" in info);
  assert.equal(info.alias, alias);
  assert.deepEqual(await projectList({ project: file("b") }), []);
  assert.deepEqual(await projectList({ global: true }), []);
  assert.equal((await pluginInfo({ project, alias, name: "echo", kind: "action" }) as { name: string }).name.includes("echo"), true);
  const before = await readFile(file("a/jr.yaml"), "utf8");
  await assert.rejects(update({ target: "missing", project }), /没有依赖/);
  await assert.rejects(install({ project, frozenLockfile: true, target: "sample" }), /frozen-lockfile/);
  assert.equal(await readFile(file("a/jr.yaml"), "utf8"), before);
  await assert.rejects(add({ target, project: home }), /全局环境|找不到清单/);
  await add({ target, global: true });
  await assert.rejects(stat(launcher(home, "hello")), { code: "ENOENT" });
  await assert.rejects(link({ target: "hello", project }), /不支持字段 project/);
  const linked = await link({ target: "hello" });
  assert(object(linked) && typeof linked.file === "string");
  const invoked = spawnSync(windows ? process.env.ComSpec! : linked.file,
    windows ? ["/d", "/c", linked.file] : [], { encoding: "utf8", env: { ...process.env, JR_HOME: home } });
  assert.equal(invoked.status, 0, invoked.stderr);
  assert.equal(invoked.stdout.trim(), "hello");
  await unlink({ target: "hello" });
  const globalInfo = await projectInfo({ global: true, name: alias });
  assert(object(globalInfo) && "alias" in globalInfo);
  assert.equal(globalInfo.alias, alias);
  await remove({ target: alias, project });
  await assert.rejects(remove({ target: alias, project }), /没有依赖/);
  const profile = await put("profile", "# user\n");
  const preview = await setup({ profile });
  assert(object(preview));
  assert.equal(preview.mode, "preview");
  assert.equal(await readFile(profile, "utf8"), "# user\n");
});

test("定向全局接入不协调其他依赖的旧链接，更新所属依赖时才撤销", async t => {
  const { file, home, put } = await projectWorkspace(t);
  await put("old/jr.yaml", { name: "old-tool", exports: { cli: { hello: "./hello.mjs" } } });
  await put("old/hello.mjs", 'console.log("hello");');
  await add({ target: file("old"), global: true });
  await link({ target: "hello" });
  const path = launcher(home, "hello");
  const before = await readFile(path);
  await put("old/jr.yaml", { name: "old-tool", exports: {} });
  await put("new/jr.yaml", { name: "new-tool" });
  await add({ target: file("new"), global: true });
  assert.partialDeepStrictEqual(await projectInfo({ global: true, name: "new-tool" }), { alias: "new-tool" });
  assert.deepEqual(await readFile(path), before);
  await update({ target: "old-tool", global: true });
  await assert.rejects(stat(path), { code: "ENOENT" });
});

test("自定义全局命令能直接调用，但不创建依赖 project run 分派的链接", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const tool = await put("tool/jr.yaml", { exports: { cli: { hello: { commands: { say: "./hello.mjs" } } } } });
  await put("tool/hello.mjs", 'export default () => "hello";');
  await put("home/jr.yaml", { plugins: { sample: tool }, exports: { cli: { hello: "sample#cli/hello" } } });
  const direct = globalCli(path, "hello", "say");
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(direct.stdout.trim(), "hello");
  await assert.rejects(link({ target: "hello" }), /自定义全局命令环境.*受管链接/);
  await assert.rejects(stat(launcher(home, "hello")), { code: "ENOENT" });
});

test("查询区分列表和详情，项目同名时用实际别名选中", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("a/jr.yaml", { name: "sample" });
  await put("b/jr.yaml", { name: "sample" });
  await put("app/jr.yaml", { plugins: { first: "../a/jr.yaml", second: "../b/jr.yaml" } });
  const project = file("app");
  await assert.rejects(projectInfo({ project }), /name/);
  await assert.rejects(pluginInfo({ project }), /name/);
  await assert.rejects(pluginList({ source: "local", version: "1.0.0" }), /互斥/);
  await assert.rejects(projectList({ project, name: "sample" }), /不支持字段 name/);
  await assert.rejects(projectInfo({ project, name: "sample" }), /别名.*first.*second/);
  assert.partialDeepStrictEqual(await projectInfo({ project, name: "second" }), { alias: "second", directory: file("b") });
});

test("另一项目 run 中组合 ctx.call 与 ctx.get，失败阻断后续副作用", async t => {
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("a/jr.yaml", { plugins: {} });
  const lock = await put("a/jr.lock", { plugins: {} });
  await put("tool/jr.yaml", { name: "sample", exports: { actions: { echo: "./echo.mjs" } } });
  await put("tool/echo.mjs", "export default input => input;");
  await put("caller/jr.yaml", { plugins: { manager: join(import.meta.dirname, "../../plugins/just-run/project/jr.yaml") },
    exports: { actions: { parent: { module: "./parent.mjs", callbacks: { "/add": {}, "/info": {}, "/entry": {} }, slots: ["/list", "/normal"] },
      normal: "./normal.mjs", failure: { module: "./failure.mjs", slots: ["/step"] } } } });
  await put("caller/normal.mjs", "export default () => ({exitCode: 1});");
  await put("caller/parent.mjs", `export default async (input, ctx) => {
    const added = await ctx.call(input.add, {project: input.project, target: input.target});
    const alias = added.tools[0].alias;
    const info = await ctx.call(input.info, {project: input.project, name: alias});
    const entry = await ctx.call(input.entry, {project: input.project, alias, name: 'echo', kind: 'action'});
    const list = await ctx.get(input.list);
    const normal = await ctx.call(input.normal);
    return {alias, info, entry, list, normal};
  };`);
  await put("caller/failure.mjs", `import {writeFile} from 'node:fs/promises';
  export default async (input, ctx) => {
    await ctx.call(input.step);
    await writeFile(input.marker, 'should not exist');
  };`);
  await put("request.json", { run: { $parent: { project: file("a"), target: file("tool"), add: {"$manager.add": {}}, info: {"$manager.projectInfo": {}}, entry: {"$manager.pluginInfo": {}}, list: {"$manager.projectList": {project: file("a")}}, normal: {"$normal": {}} } } });
  const project = file("a");
  const run = (request: string) => globalCli(file("caller"), "run", "--project", file("caller"), file(request));
  const ok = run("request.json");
  assert.equal(ok.status, 0, ok.stderr);
  assert.partialDeepStrictEqual(JSON.parse(ok.stdout), [{ id: "default", result: {
    alias: "sample", info: { alias: "sample" }, entry: { kind: "action", name: "sample.echo" },
    list: [{ alias: "sample" }], normal: { exitCode: 1 },
  } }]);

  async function expectFailure(action: string, input: Record<string, unknown>, diagnostic: RegExp) {
    const marker = file("marker");
    const before = await Promise.all([readFile(manifest), readFile(lock)]);
    await put("failure.json", { run: { $failure: { marker, step: { ["$manager." + action]: { project, ...input } } } } });
    const failed = run("failure.json");
    assert.equal(failed.status, 1, failed.stderr);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, diagnostic);
    await assert.rejects(stat(marker), { code: "ENOENT" });
    assert.deepEqual(await Promise.all([readFile(manifest), readFile(lock)]), before);
  }
  await expectFailure("update", { target: "missing" }, /没有依赖.*missing/);
  await expectFailure("install", { target: "sample", frozenLockfile: true }, /frozen-lockfile/);
  await expectFailure("projectInfo", {}, /name/);
  const action = globalCli(file("caller"), "run", "--project", project, "sample.echo", "still loaded");
  assert.equal(action.status, 0, action.stderr);
  assert.deepEqual(JSON.parse(action.stdout), [{ id: "default", result: "still loaded" }]);
  const removed = globalCli(file("caller"), "remove", "sample", "--project", project);
  assert.equal(removed.status, 0, removed.stderr);
  await expectFailure("remove", { target: "sample" }, /没有依赖.*sample/);
  const unavailable = globalCli(file("caller"), "run", "--project", project, "sample.echo", "removed");
  assert.notEqual(unavailable.status, 0);
  assert.match(unavailable.stderr, /sample\.echo/);
});

test("缺席可选包从列表跳过，按别名查询仍失败；损坏链接不被当成缺席", async t => {
  const { file, put } = await projectWorkspace(t);
  const project = file("app");
  await put("app/package.json", { name: "consumer", optionalDependencies: { absent: "1.0.0" } });
  await put("app/jr.yaml", { plugins: { maybe: { package: "absent", optional: true } } });
  assert.deepEqual(await projectList({ project }), []);
  await assert.rejects(projectInfo({ project, name: "maybe" }), /未安装/);
  await assert.rejects(pluginInfo({ project, alias: "maybe", name: "x" }), /未安装/);
  await assert.rejects(findProjectSource(file("app/jr.yaml"), "maybe", { package: "absent", optional: true }, "1.0.0"), /--version/);
  await put("home/package.json", { optionalDependencies: { absent: "1.0.0" } });
  await put("home/jr.yaml", { plugins: { maybe: { package: "absent", optional: true } } });
  assert.deepEqual(await pluginList({ global: true }), []);
  await put("tool/jr.yaml", { name: "sample", exports: { actions: { echo: "./echo.mjs" } } });
  await put("tool/echo.mjs", "export default input => input;");
  await add({ target: file("tool"), global: true });
  assert.equal((await projectList({ global: true }) as unknown[]).length, 1);
  const { mkdir, symlink } = await import("node:fs/promises");
  await mkdir(file("app/node_modules"), { recursive: true });
  await symlink(file("missing"), file("app/node_modules/absent"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(projectList({ project }), /链接已失效/);
});
