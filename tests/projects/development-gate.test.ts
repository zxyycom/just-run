import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, realpath, symlink } from "node:fs/promises";
import { dirname } from "node:path";
import { test, type TestContext } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

async function fixture(t: TestContext) {
  const { path: cwd, file, put } = await projectWorkspace(t);
  await put("package.json", { type: "module" });
  await put("tsconfig.json", {
    compilerOptions: { noEmit: true, skipLibCheck: true, types: ["node"] },
    include: ["plugins/**/*.ts"],
  });
  await put("scripts/dev-plugins.json", ["default"]);
  await mkdir(file("plugins/contracts"), { recursive: true });
  await copyFile(new URL("../../plugins/contracts/values.ts", import.meta.url), file("plugins/contracts/values.ts"));
  for (const script of ["check", "gate", "docs", "dev-plugins"]) {
    const path = "scripts/" + script + ".ts";
    await copyFile(new URL("../../" + path, import.meta.url), file(path));
  }
  for (const name of ["typescript", "@types/node", "@zxyycom/vibe-check", "@just-run/contracts"]) {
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
    return { status: result.status, output: result.stdout + result.stderr };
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
  const git = spawnSync("git", ["init", "--quiet", "--template="], { cwd, encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr || git.error?.message);

  const main = run("gate");
  assert.equal(main.status, 0, main.output);
  assert.ok(existsSync(file("integrations-ran")), main.output);
  assert.match(main.output, /无法比较 Git 变更.*清单外插件：/);
  assert.match(main.output, /extensions\/extra/);
  assert.match(main.output, /(?:：|、)extra(?:、|。)/);

  const selected = run("gate", "--plugin", "extensions/extra");
  assert.equal(selected.status, 1, selected.output);
  assert.match(selected.output, /typecheck .*failed/);
  assert.match(selected.output, /plugin:extensions\/extra .*failed/);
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
  assert.equal(missing.status, 1, missing.output);
  for (const name of required) {
    assert.match(missing.output, new RegExp("缺少依赖 " + name));
    await put(`plugins/extra/node_modules/${name}/package.json`, { name, version: "1.0.0" });
  }
  const ready = run("check", "--plugin", "extra");
  assert.equal(ready.status, 0, ready.output);
});
