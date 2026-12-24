import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("无 Git 比较基准时保守运行主线，不运行默认插件的专项测试", t => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "jr-gate-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path: string, content: string) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  write("package.json", '{"type":"module"}');
  write("README.md", "# 门禁测试夹具\n");
  write("scripts/dev-plugins.json", '["default"]');
  // 这里只验证真实门禁的选择与退出状态，不重复启动编译器。
  write("scripts/check.ts", "export {};");
  for (const script of ["gate.ts", "docs.ts", "dev-plugins.ts"]) {
    copyFileSync(new URL("../../scripts/" + script, import.meta.url), join(root, "scripts", script));
  }
  const scope = join(root, "node_modules/@zxyycom");
  mkdirSync(scope, { recursive: true });
  const dependency = realpathSync(fileURLToPath(new URL("../../node_modules/@zxyycom/vibe-check", import.meta.url)));
  symlinkSync(dependency, join(scope, "vibe-check"), "junction");

  for (const domain of ["execution", "projects", "hosting", "relations", "scheduling", "service", "installation", "distribution"]) {
    write(`tests/${domain}/fixture.test.ts`, "export {};");
  }
  write("tests/integrations/fixture.test.ts", `
    import { writeFileSync } from "node:fs";
    writeFileSync("integrations-ran", "");
  `);
  write("plugins/default/package.json", "{}");
  write("plugins/default/tests/special.test.mjs", 'throw new Error("专项测试不能进入主线");');
  write("plugins/extra/package.json", "{}");

  const git = spawnSync("git", ["init", "--quiet", "--template="], { cwd: root, encoding: "utf8" });
  assert.equal(git.status, 0, git.stderr || git.error?.message);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // 子门禁需要启动独立的 Node 测试运行器。
  const gate = spawnSync(process.execPath, ["scripts/gate.ts"], { cwd: root, env, encoding: "utf8", timeout: 30_000 });
  const output = gate.stdout + gate.stderr;
  assert.equal(gate.status, 0, gate.error?.message ?? output);
  assert.ok(existsSync(join(root, "integrations-ran")), output);
  assert.match(output, /无法比较 Git 变更.*清单外插件：extra/);
});
