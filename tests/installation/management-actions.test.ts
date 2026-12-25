import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { manageProject } from "../../plugins/install/install.ts";
import { findProjectSource } from "../../plugins/project/source.ts";
import { add, install, link, pluginInfo, pluginList, projectInfo, projectList, remove, setup, unlink, update } from "../../plugins/manager/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const windows = process.platform === "win32";
const launcher = (home: string, name: string) => join(home, "bin", name + (windows ? ".cmd" : ""));

function globalCli(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    cwd, encoding: "utf8", timeout: 45_000, env: { ...process.env, JR_INVOKED_AS: "global-jr" },
  });
}

test("管理动作选择明确目标、返回可查询数据并保留全局隔离", async t => {
  const { path, file, home, put, cleanup } = await projectWorkspace(t);
  const cwd = process.cwd();
  process.chdir(path);
  cleanup.defer(() => process.chdir(cwd));
  const manifest = await put("a/jr.yaml", { plugins: {} });
  await put("tool/jr.yaml", { name: "sample", exports: { cli: { hello: "./hello.mjs" } } });
  await put("tool/hello.mjs", 'console.log("hello");');
  const target = file("tool"), project = file("a");
  const before = await readFile(manifest);
  await assert.rejects(add({ target }), /指定 project/);
  await assert.rejects(add({ target, project, global: true }), /互斥/);
  await assert.rejects(add({ target, global: false }), /global.*true/);
  await assert.rejects(update({ project, targt: "sample" }), /targt/);
  await assert.rejects(install({ project, frozenLockfile: true, target: "sample" }), /frozen-lockfile/);
  assert.deepEqual(await readFile(manifest), before);
  await assert.rejects(stat(home), { code: "ENOENT" });
  const result = await add({ target: "file:" + target, project });
  assert.partialDeepStrictEqual(result, { file: manifest, tools: [{ alias: "sample" }] });
  assert.deepEqual(await projectList({ global: true }), []);
  await add({ target, global: true });
  await symlink(home, file("home-alias"), windows ? "junction" : "dir");
  await assert.rejects(remove({ target: "sample", project: file("home-alias") }), /全局环境/);
  await remove({ target: "sample", project });
  assert.deepEqual(await projectList({ project }), []);
  assert.partialDeepStrictEqual(await projectList({ global: true }), [{ alias: "sample" }]);
});

test("全局接入、创建链接与撤销分别生效", async t => {
  const { file, home, put } = await projectWorkspace(t);
  await put("tool/jr.yaml", { name: "sample", exports: { cli: { hello: "./hello.mjs" } } });
  await put("tool/hello.mjs", 'console.log("hello");');
  await add({ target: file("tool"), global: true });
  const path = launcher(home, "hello");
  for (const input of [{ target: "hello", project: file("tool") }, { target: "hello", global: false }]) {
    await assert.rejects(link(input), /project|全局环境/);
  }
  await assert.rejects(stat(path), { code: "ENOENT" });
  await assert.rejects(link({ target: "hello" }), /JR 启动入口/);
  await assert.rejects(manageProject("link", { target: "hello" }), /JR 启动入口/);
  await assert.rejects(stat(path), { code: "ENOENT" });
  const linked = await manageProject("link", { target: "hello" }, { launcherEntry: cli });
  assert.partialDeepStrictEqual(linked, { file: path });
  const invoked = spawnSync(windows ? process.env.ComSpec! : path,
    windows ? ["/d", "/c", path] : [], { encoding: "utf8", timeout: 45_000, env: { ...process.env, JR_HOME: home } });
  assert.equal(invoked.status, 0, invoked.stderr);
  assert.equal(invoked.stdout.trim(), "hello");
  await unlink({ target: "hello" });
  await assert.rejects(stat(path), { code: "ENOENT" });
  assert.partialDeepStrictEqual(await projectList({ global: true }), [{ alias: "sample" }]);
});

test("设置动作拒绝项目目标及拼错的配置文件字段", async t => {
  const { file, home } = await projectWorkspace(t);
  const profile = file("profile");
  await assert.rejects(setup({ apply: true, profile, project: file("tool") }), /不支持字段 project/);
  await assert.rejects(setup({ apply: true, profile, profle: file("other") }), /不支持字段 profle/);
  await assert.rejects(stat(home), { code: "ENOENT" });
  await assert.rejects(stat(profile), { code: "ENOENT" });
});

test("接手命令名只撤销该旧链接；更新原依赖才撤销剩余旧链接", async t => {
  const { file, home, put } = await projectWorkspace(t);
  await put("old/jr.yaml", { name: "old-tool", exports: { cli: { hello: "./hello.mjs", goodbye: "./hello.mjs" } } });
  await put("old/hello.mjs", 'console.log("hello");');
  await add({ target: file("old"), global: true });
  const direct = globalCli(home, "link", "hello");
  assert.equal(direct.status, 0, direct.stderr);
  assert((await stat(launcher(home, "hello"))).isFile());
  await put("caller/jr.yaml", { plugins: { manager: join(import.meta.dirname, "../../plugins/manager/jr.yaml") } });
  const request = await put("link.json", { run: { "$manager.link": { target: "goodbye" } } });
  const composed = globalCli(home, "run", "--project", file("caller"), request);
  assert.equal(composed.status, 0, composed.stderr);
  const untouched = launcher(home, "goodbye");
  const before = await readFile(untouched);
  await put("old/jr.yaml", { name: "old-tool", exports: {} });
  await put("new/jr.yaml", { name: "new-tool", exports: { cli: { hello: "./hello.mjs" } } });
  await put("new/hello.mjs", 'console.log("replacement");');
  await add({ target: file("new"), global: true });
  assert.partialDeepStrictEqual(await pluginList({ global: true }), [{ name: "hello", project: "new-tool" }]);
  await assert.rejects(stat(launcher(home, "hello")), { code: "ENOENT" });
  assert.deepEqual(await readFile(untouched), before);
  await update({ target: "old-tool", global: true });
  await assert.rejects(stat(untouched), { code: "ENOENT" });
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
  await put("caller/jr.yaml", { plugins: { manager: join(import.meta.dirname, "../../plugins/manager/jr.yaml") },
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
  const project = file("a");
  await put("request.json", { run: { $parent: {
    project, target: "../tool", add: { "$manager.add": {} }, info: { "$manager.projectInfo": {} },
    entry: { "$manager.pluginInfo": {} }, list: { "$manager.projectList": { project } }, normal: { $normal: {} },
  } } });
  const run = (request: string) => globalCli(file("caller"), "run", "--project", file("caller"), file(request));
  const ok = run("request.json");
  assert.equal(ok.status, 0, ok.stderr);
  assert.partialDeepStrictEqual(JSON.parse(ok.stdout), [{ id: "default", result: {
    alias: "sample", info: { alias: "sample" }, entry: { kind: "action", name: "sample.echo" },
    list: [{ alias: "sample" }], normal: { exitCode: 1 },
  } }]);

  const marker = file("marker");
  const before = await Promise.all([readFile(manifest), readFile(lock)]);
  await put("failure.json", { run: { $failure: { marker, step: { "$manager.update": { project, target: "missing" } } } } });
  const failed = run("failure.json");
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /没有依赖.*missing/);
  await assert.rejects(stat(marker), { code: "ENOENT" });
  assert.deepEqual(await Promise.all([readFile(manifest), readFile(lock)]), before);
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
  await put("tool/jr.yaml", { name: "sample", exports: { cli: { hello: "./hello.mjs" } } });
  await put("tool/hello.mjs", 'console.log("hello");');
  await add({ target: file("tool"), global: true });
  assert.deepEqual(await pluginList({ global: true }), [
    { name: "hello", kind: "cli", project: "sample", version: "local", description: "" },
  ]);
  await mkdir(file("app/node_modules"), { recursive: true });
  await symlink(file("missing"), file("app/node_modules/absent"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(projectList({ project }), /链接已失效/);
});
