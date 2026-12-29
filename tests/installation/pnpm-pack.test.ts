import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { delimiter, dirname } from "node:path";
import { test, type TestContext } from "node:test";
import { planPack, pnpmVersion } from "../../plugins/pnpm/pnpm.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function packWorkspace(t: TestContext) {
  const { file, put, home, cleanup } = await projectWorkspace(t);
  const pkg = { name: "stamp", version: "1.0.0" };
  // 预演和磁盘只提供包身份和文件表，额外字段必须来自本次传入的对象。
  await put("author/package.json", pkg);
  const report = { ...pkg, filename: "stamp.tgz", files: [{ path: "package.json" }] };
  const windows = process.platform === "win32";
  const cli = await put(windows ? "bin/node_modules/pnpm/bin/pnpm.mjs" : "bin/pnpm",
    `#!/usr/bin/env node
process.getBuiltinModule("fs").writeFileSync(process.argv[1] + ".called", "");
console.log(process.argv.includes("--version") ? "${pnpmVersion}" : JSON.stringify(${JSON.stringify(report)}));
`);
  if (!windows) await chmod(cli, 0o755);
  const env = t.mock.property(process, "env", {
    PATH: [file("bin"), dirname(process.execPath)].join(delimiter), SystemRoot: process.env.SystemRoot,
    HOME: file("user"), JR_HOME: home, pnpm_config_offline: "true",
  });
  cleanup.defer(() => env.mock.restore());
  return { pkg, invoked: cli + ".called", options: { directory: file("author"), metadataArchive: file("meta.tgz") } };
}

test("planPack 在预演前固定大包元数据，副本改写不影响作者", async t => {
  const { pkg, invoked, options } = await packWorkspace(t);
  const values = Array.from({ length: 100_000 }, (_, i) => i);
  let deep: unknown = "leaf";
  for (let i = 0; i < 120; i++) deep = { nested: deep };
  const shared = { tags: ["original"] };
  const manifest = { ...pkg, values, deep, shared, ["__proto__"]: shared };
  const plan = planPack({ ...options, manifest });
  shared.tags[0] = "author";
  const { packed } = await plan;
  assert(existsSync(invoked));
  const original = { tags: ["original"] };
  assert.deepEqual(packed, { ...pkg, values, deep, shared: original, ["__proto__"]: original });
  assert(Array.isArray(packed.values));
  packed.values[0] = -1;
  assert.equal(values[0], 0);
});

test("planPack 在调用 pnpm 前拒绝会丢值的元数据和循环引用", async t => {
  const { pkg, invoked, options } = await packWorkspace(t);
  const cycle: unknown[] = [];
  cycle.push(cycle);
  for (const bad of [Infinity, NaN, undefined, Array(1), Object.assign([0], { extra: 1 }), new Date(0), cycle]) {
    await assert.rejects(planPack({ ...options, manifest: { ...pkg, bad } }),
      /package\.json\/bad.*(?:JSON|循环)/);
    assert(!existsSync(invoked));
  }
});
