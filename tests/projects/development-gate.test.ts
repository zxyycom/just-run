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
    // 只有同名的两个插件有入口：漏传点名时没有输入，误选兄弟插件则类型报错。
    include: ["plugins/**/index.ts"],
  });
  for (const name of ["typescript", "@types/node", "@just-run/contracts", "@zxyycom/vibe-check"]) {
    const path = "node_modules/" + name;
    await mkdir(dirname(file(path)), { recursive: true });
    await symlink(await realpath(new URL("../../" + path, import.meta.url)), file(path), "junction");
  }
  await put("plugins/default/package.json", {});
  await put("plugins/extensions/extra/package.json", {});
  await put("plugins/extensions/extra/index.ts", "export {};");
  await put("plugins/other/extra/index.ts", 'const count: number = "wrong";');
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

test("无 Git 基准仍跑九域；类型通过，只有点名插件的测试失败也让门禁失败", async t => {
  const { cwd, put, file, run } = await fixture(t);
  await put("README.md", "# 门禁测试夹具\n");
  const domains = [
    "execution", "projects", "hosting", "relations", "scheduling", "service", "installation", "distribution", "integrations",
  ];
  const mark = 'import { writeFileSync } from "node:fs"; writeFileSync(new URL("ran", import.meta.url), "");';
  for (const domain of domains) await put(`tests/${domain}/fixture.test.ts`, mark);
  await put("plugins/default/tests/special.test.mjs", mark);
  await put("plugins/other/extra/package.json", {});
  await put("plugins/other/extra/web/check.test.mjs", mark);
  await put("plugins/extensions/extra/web/check.test.mjs", mark + '\nthrow new Error("点名测试失败");');
  const git = spawnSync("git", ["init", "--quiet", "--template="], { cwd, encoding: "utf8", timeout: 10_000 });
  if (git.error) throw git.error;
  assert.equal(git.status, 0, git.stderr);

  const selected = run("gate", "--plugin", "extensions/extra");
  const report = selected.stdout + "\n" + selected.stderr;
  assert.equal(selected.status, 1, report);
  for (const domain of domains) assert.ok(existsSync(file(`tests/${domain}/ran`)), domain + "\n" + report);
  assert.ok(existsSync(file("plugins/extensions/extra/web/ran")), report);
  assert.ok(!existsSync(file("plugins/other/extra/web/ran")), report);
  assert.ok(!existsSync(file("plugins/default/tests/ran")), report);
  const notice = report.split("\n").find(line => line.includes("无法比较 Git 变更"));
  assert(notice, report);
  assert.match(notice, /未检查.*other\/extra/);
  assert.doesNotMatch(notice, /extensions\/extra/);
  assert.match(report, /typecheck .*passed/);
  assert.match(report, /plugin:extensions\/extra .*failed/);
  assert.match(report, /failed: 1\b/);
  assert.match(report, /unavailable: 0\b/);
  assert.match(selected.stderr, /查看详情：node .*plugins\/extensions\/extra\/web\/check\.test\.mjs/);
});

test("点名检查逐项报告缺少的必需依赖；只补必需项后，报出该插件的类型错误", async t => {
  const { put, run } = await fixture(t);
  await put("plugins/other/extra/package.json", {
    dependencies: { local: "1" },
    devDependencies: { builder: "1" },
    optionalDependencies: { feature: "1" },
    peerDependencies: { host: "1", extension: "1" },
    peerDependenciesMeta: { extension: { optional: true } },
  });
  const required = ["local", "builder", "host"];
  const missing = run("check", "--plugin", "other/extra");
  assert.equal(missing.status, 1, missing.stderr);
  for (const name of required) {
    assert.match(missing.stderr, new RegExp("缺少依赖 " + name));
    await put(`plugins/other/extra/node_modules/${name}/package.json`, { name, version: "1.0.0" });
  }
  const checked = run("check", "--plugin", "other/extra");
  const report = checked.stdout + "\n" + checked.stderr;
  assert.equal(checked.status, 1, report);
  assert.match(report, /other[/\\]extra[/\\]index\.ts.*TS2322/);
});
