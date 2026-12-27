import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, symlink } from "node:fs/promises";
import { dirname } from "node:path";
import { test, type TestContext } from "node:test";
import { developmentWorkspace } from "./fixtures/development.ts";

async function fixture(t: TestContext) {
  const { root: cwd, file, put } = await developmentWorkspace(t, ["default"], ["check", "gate", "docs"]);
  await put("tsconfig.json", {
    compilerOptions: { noEmit: true, skipLibCheck: true, types: ["node"] },
    include: ["plugins/**/*.ts"],
  });
  await mkdir(file("node_modules/@just-run"), { recursive: true });
  await symlink(file("plugins/contracts"), file("node_modules/@just-run/contracts"), "junction");
  for (const name of ["typescript", "@types/node", "@zxyycom/vibe-check"]) {
    const path = "node_modules/" + name;
    await mkdir(dirname(file(path)), { recursive: true });
    await symlink(await realpath(new URL("../../" + path, import.meta.url)), file(path), "junction");
  }
  await put("plugins/default/package.json", {});
  await put("plugins/default/index.ts", "export {};");
  await put("plugins/extra/package.json", {});
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // 子门禁需要启动独立的 Node 测试运行器。
  function run(script: string, ...args: string[]) {
    const result = spawnSync(process.execPath, ["scripts/" + script + ".ts", ...args],
      { cwd, env, encoding: "utf8", timeout: 30_000 });
    if (result.error) throw result.error;
    return result;
  }
  return { cwd, file, put, run };
}

test("无 Git 基准时运行主线；点名后插件的类型错误和失败测试都传到门禁", async t => {
  const { cwd, put, file, run } = await fixture(t);
  await put("README.md", "# 门禁测试夹具\n");
  for (const domain of ["execution", "projects", "hosting", "relations", "scheduling", "service", "installation", "distribution"]) {
    await put(`tests/${domain}/fixture.test.ts`, "export {};");
  }
  await put("tests/integrations/fixture.test.ts", 'import { writeFileSync } from "node:fs"; writeFileSync("integrations-ran", "");');
  await put("plugins/default/tests/special.test.mjs", 'throw new Error("专项测试不能进入主线");');
  await put("plugins/extensions/extra/package.json", {});
  await put("plugins/extensions/extra/index.ts", 'const count: number = "wrong";');
  await put("plugins/extensions/extra/web/check.test.mjs", 'throw new Error("选中才报错");');
  const git = spawnSync("git", ["init", "--quiet", "--template="], { cwd, encoding: "utf8", timeout: 10_000 });
  if (git.error) throw git.error;
  assert.equal(git.status, 0, git.stderr);

  const main = run("gate");
  assert.equal(main.status, 0, main.stderr || main.stdout);
  assert.ok(existsSync(file("integrations-ran")), main.stdout);
  const notice = main.stdout + "\n" + main.stderr;
  assert.match(notice, /无法比较 Git 变更.*清单外插件：/);
  assert.match(notice, /extensions\/extra/);
  assert.match(notice, /(?:：|、)extra(?:、|。)/);

  const selected = run("gate", "--plugin", "extensions/extra");
  assert.equal(selected.status, 1, selected.stderr || selected.stdout);
  const report = selected.stdout + "\n" + selected.stderr;
  assert.match(report, /typecheck .*failed/);
  assert.match(report, /plugin:extensions\/extra .*failed/);
});

test("点名检查直接依赖和必需 peer，允许缺少可选包", async t => {
  const { put, run } = await fixture(t);
  await put("plugins/extra/package.json", {
    dependencies: { local: "1" },
    devDependencies: { builder: "1" },
    optionalDependencies: { feature: "1" },
    peerDependencies: { host: "1", extension: "1" },
    peerDependenciesMeta: { extension: { optional: true } },
  });
  const required = ["local", "builder", "host"];
  const missing = run("check", "--plugin", "extra");
  assert.equal(missing.status, 1, missing.stderr);
  for (const name of required) {
    assert.match(missing.stderr, new RegExp("缺少依赖 " + name));
    await put(`plugins/extra/node_modules/${name}/package.json`, { name, version: "1.0.0" });
  }
  const ready = run("check", "--plugin", "extra");
  assert.equal(ready.status, 0, ready.stderr || ready.stdout);
});
