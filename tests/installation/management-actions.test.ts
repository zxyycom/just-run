import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, readFile, symlink } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { invocation } from "../../plugins/cli/invocation.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { runEnvironment } from "../../plugins/launcher/start.ts";
import { add, deps, inspect, install, link, remove, setup, show, unlink, update } from "../../plugins/manager/index.ts";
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
  const manifest = await put("home-app/jr.yaml", { plugins: {} });
  await put("tool/jr.yaml", { name: "sample" });
  const target = file("tool"), directory = file("home-app");
  const before = await readFile(manifest);
  // JS 宿主只改了函数名、仍传旧目标选项时，不能把本地操作解释成全局写入。
  const legacy = { projectFile: manifest, launcherEntry: cli };
  await assert.rejects(manageDependencies("add", { target }, legacy), /projectFile.*consumerManifest/);
  await assert.rejects(add({ target }), /指定 in/);
  await assert.rejects(add({ target, in: directory, global: true }), /互斥/);
  await assert.rejects(add({ target, global: false }), /global.*true/);
  await assert.rejects(update({ in: directory, targt: "sample" }), /targt/);
  await assert.rejects(install({ in: directory, frozenLockfile: true, target: "sample" }), /frozen-lockfile/);
  assert.deepEqual(await readFile(manifest), before);
  await assert.rejects(lstat(home), { code: "ENOENT" });
  const result = await add({ target: "file:" + target, in: directory });
  assert.partialDeepStrictEqual(result, { file: manifest, tools: [{ alias: "sample" }] });
  await assert.rejects(lstat(home), { code: "ENOENT" });
  await add({ target, global: true });
  await symlink(home, file("home-alias"), windows ? "junction" : "dir");
  await assert.rejects(remove({ target: "sample", in: file("home-alias") }), /全局环境/);
  await remove({ target: "sample", in: directory });
  assert.deepEqual(await deps({ in: directory }), []);
  assert.partialDeepStrictEqual(await deps({ global: true }), [{ alias: "sample" }]);
});

test("全局建链只认显式声明的入口，按原路径执行；撤链保留绑定", async t => {
  const { file, home, put } = await projectWorkspace(t);
  await put("tool/jr.yaml", { name: "sample", exports: { cli: { hello: "./hello.mjs" } } });
  await put("tool/hello.mjs", 'console.log("hello");');
  await add({ target: file("tool"), global: true });
  const path = launcher(home, "hello");
  await assert.rejects(link({ target: "hello", in: file("tool") }), /不支持字段 in/);
  await assert.rejects(link({ target: "hello", global: false }), /全局环境/);
  // 仅声明了普通入口，即使调用名和同目录的另一入口都像全局宿主也不能建链。
  const ordinary = await put("host/jr.js", 'console.log("jr");');
  await put("host/global-jr.js", 'console.log("other host");');
  const env = t.mock.property(process, "env", { ...process.env, JR_INVOKED_AS: "global-jr", JR_CLI: "global-jr" });
  try {
    await assert.rejects(invocation.run({ launcherEntry: ordinary }, () => link({ target: "hello" })), /hello.*launcherEntry/);
  } finally {
    env.mock.restore();
  }
  await assert.rejects(manageDependencies("link", { target: "hello" }), /hello.*launcherEntry/);
  await assert.rejects(lstat(path), { code: "ENOENT" });
  const launcherEntry = await put("host/fixed.mjs",
    `console.log("fixed host"); await import(${JSON.stringify(pathToFileURL(cli).href)});`);
  const linked = await manageDependencies("link", { target: "hello" }, { launcherEntry });
  assert.partialDeepStrictEqual(linked, { file: path });
  const invoked = spawnSync(windows ? process.env.ComSpec! : path,
    windows ? ["/d", "/c", path] : [], { encoding: "utf8", timeout: 45_000, env: { ...process.env, JR_HOME: home } });
  assert.equal(invoked.status, 0, invoked.stderr);
  assert.deepEqual(invoked.stdout.trim().split(/\r?\n/), ["fixed host", "hello"]);
  await unlink({ target: "hello" });
  await assert.rejects(lstat(path), { code: "ENOENT" });
  assert.partialDeepStrictEqual(await deps({ global: true }), [{ alias: "sample" }]);
});

test("包命令拒绝不安全或不可用的入口，失败不留下链接", async t => {
  const { home, file, put } = await projectWorkspace(t);
  await put("home/jr.yaml", { plugins: { sample: { package: "tool" } } });
  await put("home/package.json", { dependencies: { tool: "1.0.0" } });
  await put("home/node_modules/tool/package.json", { name: "tool", version: "1.0.0" });
  await put("home/node_modules/tool/jr.yaml", { exports: { cli: { hello: "./hello.mjs" } } });
  await put("home/node_modules/tool/hello.mjs", 'console.log("hello");');
  const path = launcher(home, "hello");
  // 用现有文件区分路径安全检查和文件缺失；Windows 本身不允许双引号文件名。
  const unsafe = windows ? file('bad".js') : await put('bad".js', "");
  for (const [launcherEntry, reason] of [
    [relative(process.cwd(), cli), /hello.*不安全.*launcherEntry/], [unsafe, /hello.*不安全.*launcherEntry/],
    [home, /hello.*不可用.*launcherEntry/], [file("missing.mjs"), /hello.*不可用.*launcherEntry/],
  ] as const) {
    await assert.rejects(manageDependencies("link", { target: "hello" }, { launcherEntry }), reason, launcherEntry);
    await assert.rejects(lstat(path), { code: "ENOENT" });
  }
});

test("设置动作拒绝项目目标及拼错的配置文件字段", async t => {
  const { file, home } = await projectWorkspace(t);
  const profile = file("profile");
  await assert.rejects(setup({ apply: true, profile, in: file("tool") }), /不支持字段 in/);
  await assert.rejects(setup({ apply: true, profile, profle: file("other") }), /不支持字段 profle/);
  await assert.rejects(lstat(home), { code: "ENOENT" });
  await assert.rejects(lstat(profile), { code: "ENOENT" });
});

test("接手命令名只撤销该旧链接；更新原依赖才撤销剩余旧链接", async t => {
  const { file, home, put } = await projectWorkspace(t);
  await put("old/jr.yaml", { name: "old-tool", exports: { cli: { hello: "./hello.mjs", goodbye: "./hello.mjs" } } });
  await put("old/hello.mjs", 'console.log("hello");');
  await add({ target: file("old"), global: true });
  const direct = globalCli(home, "link", "hello");
  assert.equal(direct.status, 0, direct.stderr);
  assert((await lstat(launcher(home, "hello"))).isFile());
  await put("caller/jr.yaml", { plugins: { manager: join(import.meta.dirname, "../../plugins/manager/jr.yaml") } });
  const request = await put("link.json", { run: { "$manager.link": { target: "goodbye" } } });
  const composed = globalCli(home, "run", "--in", file("caller"), request);
  assert.equal(composed.status, 0, composed.stderr);
  const untouched = launcher(home, "goodbye");
  const before = await readFile(untouched);
  await put("old/jr.yaml", { name: "old-tool", exports: {} });
  await put("new/jr.yaml", { name: "new-tool", exports: { cli: { hello: "./hello.mjs" } } });
  await put("new/hello.mjs", 'console.log("replacement");');
  await add({ target: file("new"), global: true });
  assert.partialDeepStrictEqual(await show({ global: true }), [{ name: "hello", provider: "new-tool" }]);
  await assert.rejects(lstat(launcher(home, "hello")), { code: "ENOENT" });
  assert.deepEqual(await readFile(untouched), before);
  await update({ target: "old-tool", global: true });
  await assert.rejects(lstat(untouched), { code: "ENOENT" });
});

test("自定义全局命令能直接调用，但不创建依赖 exec 分派的链接", async t => {
  const { home, put } = await projectWorkspace(t);
  const tool = await put("tool/jr.yaml", { exports: { cli: { hello: { commands: { say: "./hello.mjs" } } } } });
  await put("tool/hello.mjs", 'export default () => "hello";');
  await put("home/jr.yaml", { plugins: { sample: tool }, exports: { cli: { hello: "sample#cli/hello" } } });
  const direct = await runEnvironment(["hello", "say"], "global", () => assert.fail("不应回退到宿主命令"));
  assert.deepEqual(direct, { exitCode: 0, stdout: "hello", stderr: "" });
  const create = invocation.run({ globalLauncherEntry: cli }, () => link({ target: "hello" }));
  await assert.rejects(create, /自定义全局命令环境.*受管链接/);
  await assert.rejects(lstat(launcher(home, "hello")), { code: "ENOENT" });
});

test("查询区分列表和详情，项目同名时用实际别名选中", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("a/jr.yaml", { name: "sample" });
  await put("b/jr.yaml", { name: "sample" });
  const plugins = { first: "../a/jr.yaml", second: "../b/jr.yaml" };
  const manifest = await put("app/jr.yaml", { plugins });
  const project = file("app");
  await assert.rejects(inspect({ in: project, file: manifest }), /清单文件.*in.*不能同时指定/);
  assert.partialDeepStrictEqual(await deps({ in: project }), [{ alias: "first" }, { alias: "second" }]);
  await assert.rejects(deps({ in: project, alias: "" }), /alias.*非空/);
  await assert.rejects(show({ source: "local", version: "1.0.0" }), /互斥/);
  await assert.rejects(deps({ in: project, name: "sample" }), /不支持字段 name/);
  await assert.rejects(deps({ in: project, alias: "sample" }), /别名.*first.*second/);
  assert.partialDeepStrictEqual(await deps({ in: project, alias: "second" }), { alias: "second", directory: file("b") });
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
    const normal = await ctx.call(input.normal);
    const added = await ctx.call(input.add, {in: input.project, target: input.target});
    const alias = added.tools[0].alias;
    const info = await ctx.call(input.info, {in: input.project, alias});
    const entry = await ctx.call(input.entry, {in: input.project, from: alias, name: 'echo', kind: 'action'});
    const list = await ctx.get(input.list);
    return {alias, info, entry, list, normal};
  };`);
  await put("caller/failure.mjs", `import {writeFile} from 'node:fs/promises';
  export default async (input, ctx) => {
    await ctx.call(input.step);
    await writeFile(input.marker, 'should not exist');
  };`);
  const project = file("a");
  await put("request.json", { run: { $parent: {
    project, target: "../tool", add: { "$manager.add": {} }, info: { "$manager.deps": {} },
    entry: { "$manager.show": {} }, list: { "$manager.deps": { in: project } }, normal: { $normal: {} },
  } } });
  const run = (request: string) => globalCli(file("caller"), "run", "--in", file("caller"), file(request));
  const ok = run("request.json");
  assert.equal(ok.status, 0, ok.stderr);
  assert.partialDeepStrictEqual(JSON.parse(ok.stdout), [{ id: "default", result: {
    alias: "sample", info: { alias: "sample" }, entry: { kind: "action", name: "sample.echo" },
    list: [{ alias: "sample" }], normal: { exitCode: 1 },
  } }]);

  const marker = file("marker");
  const before = await Promise.all([readFile(manifest), readFile(lock)]);
  await put("failure.json", { run: { $failure: { marker, step: { "$manager.update": { in: project, target: "missing" } } } } });
  const failed = run("failure.json");
  assert.equal(failed.status, 1, failed.stderr);
  assert.equal(failed.stdout, "");
  assert.match(failed.stderr, /没有依赖.*missing/);
  await assert.rejects(lstat(marker), { code: "ENOENT" });
  assert.deepEqual(await Promise.all([readFile(manifest), readFile(lock)]), before);
});

test("缺席可选包从列表跳过，按别名查询仍失败；损坏链接不被当成缺席", async t => {
  const { file, put } = await projectWorkspace(t);
  const project = file("app");
  await put("app/package.json", { name: "consumer", optionalDependencies: { absent: "1.0.0" } });
  await put("app/jr.yaml", { plugins: { maybe: { package: "absent", optional: true } } });
  assert.deepEqual(await deps({ in: project }), []);
  await assert.rejects(deps({ in: project, alias: "maybe" }), /未安装/);
  await assert.rejects(show({ in: project, from: "maybe", name: "x" }), /未安装/);
  await assert.rejects(show({ in: project, from: "maybe", name: "x", version: "1.0.0" }), /package.*pnpm.*--version/);
  await put("home/package.json", { optionalDependencies: { absent: "1.0.0" } });
  await put("home/jr.yaml", { plugins: { maybe: { package: "absent", optional: true } } });
  await put("tool/jr.yaml", { name: "sample", exports: { cli: { hello: "./hello.mjs" } } });
  await put("tool/hello.mjs", 'console.log("hello");');
  await add({ target: file("tool"), global: true });
  const entries = await show({ global: true });
  assert(Array.isArray(entries) && entries.length === 1);
  assert.partialDeepStrictEqual(entries[0], { name: "hello", kind: "cli", provider: "sample" });
  await mkdir(file("app/node_modules"), { recursive: true });
  await symlink(file("missing"), file("app/node_modules/absent"), windows ? "junction" : "dir");
  await assert.rejects(deps({ in: project }), /链接已失效/);
});
