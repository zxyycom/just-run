import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "jr-setup-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "plugins", "bin", "plugins/contracts"]) mkdirSync(join(root, dir), { recursive: true });
  copyFileSync(new URL("../../plugins/contracts/values.ts", import.meta.url), join(root, "plugins/contracts/values.ts"));
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(join(root, "pnpm-lock.yaml"), "root lock\n");
  for (const script of ["setup-development.ts", "dev-plugins.ts"]) {
    copyFileSync(new URL("../../scripts/" + script, import.meta.url), join(root, "scripts", script));
  }
  writeFileSync(join(root, "scripts/dev-plugins.json"), JSON.stringify(["alpha", "empty"]));
  const log = join(root, "calls.jsonl");
  writeFileSync(log, "");
  const mock = join(root, "bin/mock-pnpm.cjs");
  writeFileSync(mock, `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2) }) + "\\n");
    assert.ok(!Object.keys(process.env).some(name => name.toLowerCase() === "npm_config_workspace_dir"));
    assert.equal(process.env.pnpm_config_verify_deps_before_run, "false");
    if (process.env.FAIL_AT && process.cwd().endsWith(process.env.FAIL_AT)) process.exit(9);
  `);
  if (process.platform === "win32") {
    writeFileSync(join(root, "bin/pnpm.cmd"), `@echo off\r\n"${process.execPath}" "${mock}" %*\r\n`);
  } else {
    const executable = join(root, "bin/pnpm");
    writeFileSync(executable, `#!/usr/bin/env node\nimport ${JSON.stringify(pathToFileURL(mock).href)};\n`);
    chmodSync(executable, 0o755);
  }
  function plugin(name: string, manifest: object, lock = true) {
    const dir = join(root, "plugins", name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify(manifest));
    if (lock) writeFileSync(join(dir, "pnpm-lock.yaml"), `${name} lock\n`);
  }
  plugin("alpha", { dependencies: { a: "1" }, scripts: { "setup:dev": "prepare" } });
  writeFileSync(join(root, "plugins/alpha/pnpm-workspace.yaml"), "overrides: {}\n");
  plugin("beta", { devDependencies: { b: "1" } });
  plugin("empty", {}, false);
  plugin("bad", { dependencies: { b: "1" }, scripts: { "setup:dev": "prepare" } }, false);
  function execute(file: string, args: string[], extra: NodeJS.ProcessEnv = {}) {
    const result = spawnSync(process.execPath, [join(root, file), ...args], {
      cwd: root, encoding: "utf8", timeout: 30_000, env: {
        ...process.env, ...extra,
        PATH: [join(root, "bin"), dirname(process.execPath), process.env.PATH].join(delimiter),
        CALL_LOG: log,
        NPM_CONFIG_WORKSPACE_DIR: join(root, "external-workspace"),
        PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "install",
      },
    });
    if (result.error) throw result.error;
    return result;
  }
  function calls(): { cwd: string; args: string[] }[] {
    return readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
  }
  return {
    root, execute, calls,
    run: (args: string[], extra?: NodeJS.ProcessEnv) => execute("scripts/setup-development.ts", args, extra),
  };
}

const install = ["install", "--frozen-lockfile", "--ignore-scripts", "--ignore-workspace"];
test("default 按根、清单顺序准备，安装前运行插件准备且跳过无锁纯 Node 插件", (t) => {
  const lab = fixture(t);
  const result = lab.run(["default"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(lab.calls(), [
    { cwd: lab.root, args: install },
    { cwd: join(lab.root, "plugins/alpha"), args: ["run", "setup:dev"] },
    { cwd: join(lab.root, "plugins/alpha"), args: install.slice(0, -1) },
  ]);
  assert.equal(readFileSync(join(lab.root, "pnpm-lock.yaml"), "utf8"), "root lock\n");
  assert.equal(readFileSync(join(lab.root, "plugins/alpha/pnpm-lock.yaml"), "utf8"), "alpha lock\n");
});

test("plugin 只准备点名对象、去重，并在任何操作前验证全部名称", (t) => {
  const lab = fixture(t);
  const invalid = lab.run(["plugin", "beta", "../alpha"]);
  assert.equal(invalid.status, 1, invalid.stderr);
  assert.match(invalid.stderr, /找不到独立插件 \.\.\/alpha/);
  assert.deepEqual(lab.calls(), []);
  const result = lab.run(["plugin", "beta", "beta", "empty"]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(lab.calls(), [{ cwd: join(lab.root, "plugins/beta"), args: install }]);
});

test("缺锁、准备失败或命令不合法时停止并返回非零", (t) => {
  const lab = fixture(t);
  const missing = lab.run(["plugin", "bad", "beta"]);
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /bad.*pnpm-lock\.yaml/);
  assert.deepEqual(lab.calls(), []);
  const failed = lab.run(["default"], { FAIL_AT: "alpha" });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /alpha.*失败/);
  assert.equal(lab.calls().length, 2);
  const usage = lab.run(["plugin"]);
  assert.equal(usage.status, 1, usage.stderr);
  assert.match(usage.stderr, /用法/);
});

test("导入无副作用，受信调用方可单独准备插件", (t) => {
  const lab = fixture(t);
  writeFileSync(join(lab.root, "caller.ts"), `import { preparePlugin } from './scripts/setup-development.ts';\nif (process.argv[2]) await preparePlugin('beta');\n`);
  const imported = lab.execute("caller.ts", []);
  assert.equal(imported.status, 0, imported.stderr);
  assert.deepEqual(lab.calls(), []);
  const prepared = lab.execute("caller.ts", ["yes"]);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.deepEqual(lab.calls(), [{ cwd: join(lab.root, "plugins/beta"), args: install }]);
});

test("分组插件使用完整名称，项目内、依赖目录和链接不参与发现", (t) => {
  const lab = fixture(t);
  for (const path of ["build", "group/first", "group/build", "group/build/hidden", "group/node_modules/hidden", "alpha/example"]) {
    const dir = join(lab.root, "plugins", path);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({}));
  }
  mkdirSync(join(lab.root, "plugins/yaml/example"), { recursive: true });
  writeFileSync(join(lab.root, "plugins/yaml/jr.yaml"), "name: yaml\n");
  writeFileSync(join(lab.root, "plugins/yaml/example/package.json"), "{}");
  writeFileSync(join(lab.root, "plugins/group/first/pnpm-lock.yaml"), "lock\n");
  symlinkSync(join(lab.root, "plugins/group/build"), join(lab.root, "plugins/group/link"), "junction");
  writeFileSync(join(lab.root, "scripts/dev-plugins.json"), JSON.stringify(["build", "group/first"]));
  const defaults = lab.run(["default"]);
  assert.equal(defaults.status, 0, defaults.stderr);
  assert.deepEqual(lab.calls().map(call => call.cwd), [lab.root, join(lab.root, "plugins/group/first")]);
  writeFileSync(join(lab.root, "plugins/group/build/pnpm-lock.yaml"), "lock\n");
  const selected = lab.run(["plugin", "group/build"]);
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(lab.calls().slice(2), [{ cwd: join(lab.root, "plugins/group/build"), args: install }]);
  for (const name of ["first", "group/./build", "group/../alpha", "group/link", "group/build/hidden", "group/node_modules/hidden", "alpha/example", "yaml/example"]) {
    const result = lab.run(["plugin", name]);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, /找不到独立插件/);
  }
});
