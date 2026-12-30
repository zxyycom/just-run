import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { developmentWorkspace } from "./fixtures/development.ts";

async function fixture(t: TestContext) {
  const { root, put } = await developmentWorkspace(t, ["group/alpha", "build"], ["setup-development"]);
  await put("pnpm-lock.yaml", "root lock\n");
  const log = await put("calls.jsonl", "");
  mkdirSync(join(root, "bin"));
  const windows = process.platform === "win32";
  const mock = join(root, "bin", windows ? "mock-pnpm.mjs" : "pnpm");
  copyFileSync(new URL("./fixtures/mock-pnpm.mjs", import.meta.url), mock);
  if (windows) await put("bin/pnpm.cmd", '@echo off\r\nnode "%~dp0mock-pnpm.mjs" %*\r\n');
  else chmodSync(mock, 0o755);
  await put("plugins/group/alpha/package.json", { scripts: { "setup:dev": "prepare" } });
  await put("plugins/group/alpha/pnpm-workspace.yaml", "overrides: {}\n");
  await put("plugins/group/alpha/pnpm-lock.yaml", "alpha lock\n");
  for (const name of ["build", "group/build"]) {
    await put(`plugins/${name}/package.json`, { devDependencies: { b: "1" } });
    await put(`plugins/${name}/pnpm-lock.yaml`, name + " lock\n");
  }
  function execute(file: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
    const result = spawnSync(process.execPath, ["--no-global-search-paths", join(root, file), ...args], {
      cwd: root, encoding: "utf8", timeout: 30_000, env: {
        SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, ...extra,
        PATH: [join(root, "bin"), dirname(process.execPath)].join(delimiter),
        CALL_LOG: log,
        NPM_CONFIG_WORKSPACE_DIR: join(root, "external-workspace"),
        PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "install",
      },
    });
    if (result.error) throw result.error;
    return result;
  }
  function calls() {
    return readFileSync(log, "utf8").split("\n").filter(Boolean).map((line): unknown => JSON.parse(line));
  }
  return {
    root, put, execute, calls,
    run: (args: string[], extra?: NodeJS.ProcessEnv) => execute("scripts/setup-development.ts", args, extra),
  };
}

const install = ["install", "--frozen-lockfile", "--ignore-scripts", "--ignore-workspace"];
test("default 先装根再按清单准备，插件钩子先于冻结安装，根和插件的锁均不改写", async t => {
  const { root, run, calls } = await fixture(t);
  const result = run(["default"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), [
    { cwd: root, args: install },
    { cwd: join(root, "plugins/group/alpha"), args: ["run", "setup:dev"] },
    { cwd: join(root, "plugins/group/alpha"), args: install.slice(0, -1) },
    { cwd: join(root, "plugins/build"), args: install },
  ]);
  assert.equal(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"), "root lock\n");
  assert.equal(readFileSync(join(root, "plugins/group/alpha/pnpm-lock.yaml"), "utf8"), "alpha lock\n");
});

test("plugin 先验证全部名称；跳过无锁纯 Node 插件，按完整路径去重", async t => {
  const { root, put, run, calls } = await fixture(t);
  const invalid = run(["plugin", "group/build", "group/../build"]);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /找不到独立插件 group\/\.\.\/build/);
  assert.deepEqual(calls(), []);
  await put("plugins/empty/package.json", {});
  const result = run(["plugin", "empty", "group/build", "group/build"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(calls(), [{ cwd: join(root, "plugins/group/build"), args: install }]);
});

test("缺锁时不跑钩子；钩子失败后不安装也不准备下一项", async t => {
  const { root, put, run, calls } = await fixture(t);
  await put("plugins/bad/package.json", { dependencies: { b: "1" }, scripts: { "setup:dev": "prepare" } });
  const missing = run(["plugin", "bad", "build"]);
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /bad.*pnpm-lock\.yaml/);
  assert.deepEqual(calls(), []);
  const alpha = join(root, "plugins/group/alpha");
  const failed = run(["default"], { FAIL_AT: alpha });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /alpha.*setup:dev.*失败/);
  assert.deepEqual(calls(), [{ cwd: root, args: install }, { cwd: alpha, args: ["run", "setup:dev"] }]);
});

test("导入不触发 default，受信调用方可单独准备插件", async t => {
  const { root, put, execute, calls } = await fixture(t);
  await put("caller.ts", `
    import { preparePlugin } from "./scripts/setup-development.ts";
    await preparePlugin("group/build");
  `);
  const prepared = execute("caller.ts", ["default"]);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.deepEqual(calls(), [{ cwd: join(root, "plugins/group/build"), args: install }]);
});

test("插件发现拒绝简名、链接、项目内和依赖目录中的包", async t => {
  const { file, put } = await developmentWorkspace(t, [], []);
  await put("plugins/yaml/jr.yaml", "name: yaml\n");
  for (const path of ["group/first", "group/first/hidden", "group/node_modules/hidden", "yaml/example"]) {
    await put(`plugins/${path}/package.json`, {});
  }
  symlinkSync(file("plugins/group/first"), file("plugins/group/link"), "junction");
  const { developmentPlugins } = await import(pathToFileURL(file("scripts/dev-plugins.ts")).href);
  for (const name of ["first", "group/link", "group/first/hidden", "group/node_modules/hidden", "yaml/example"]) {
    assert.throws(() => developmentPlugins([name]), new RegExp("找不到独立插件 " + name));
  }
});
