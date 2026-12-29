import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { hostedFiles } from "../../plugins/service/state/files.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function provider(t: TestContext) {
  const workspace = await projectWorkspace(t);
  const owner = await readAll(workspace.file("provider/jr.yaml"), {});
  const put = (name: string, data: unknown) => workspace.put("provider/" + name, data);
  let next = 0;
  async function stage() {
    const files = hostedFiles(workspace.file(String(next++)));
    const entry = await files.stage(owner, "./sample.cjs");
    return { identity: files.identity(), run: async () => (await import(pathToFileURL(entry).href)).default() };
  }
  return { put, stage };
}

test("CommonJS 模板插值里的 require 会冻结依赖；同名文件优先于目录，正则里的 require 不算导入", async t => {
  const { put, stage } = await provider(t);
  await put("package.json", { type: "commonjs" });
  await put("label/package.json", { main: "value" });
  await put("label/value.json", '"A"');
  await put("sample.cjs", [
    'if (true) /require("not-a-package")/.test("");',
    'module.exports = () => `${/[}]/.test("}") ? `${require("./label")}` : ""}`;',
  ].join("\n"));
  const first = await stage();
  await put("label.js", 'module.exports = "B";');
  assert.equal(await (await stage()).run(), "B");
  assert.equal(await first.run(), "A");
});

test("同一模块的动态 import 不沿用 require 的扩展名补全", async t => {
  const { put, stage } = await provider(t);
  await put("label/index.js", 'module.exports = "A";');
  await put("label.js", 'module.exports = "B";');
  await put("sample.cjs", 'require("./label"); module.exports = () => import("./label");');
  await assert.rejects(stage(), /[\\/]label.*普通文件/);
});

test("冻结直接依赖、目录 main 和传递依赖时，包元数据不受请求字节、深度和节点数限制", async t => {
  const { put, stage } = await provider(t);
  let deep: unknown = 0;
  for (let i = 0; i < 100; i++) deep = [deep];
  await put("package.json", { dependencies: { mid: "*" }, metadata: "x".repeat(1024 * 1024) });
  await put("sample.cjs", 'module.exports = () => require("./label");');
  await put("label/package.json", { main: "value.cjs", metadata: deep });
  await put("label/value.cjs", 'module.exports = require("mid");');
  await put("node_modules/mid/package.json", { name: "mid", dependencies: { addon: "*" }, metadata: Array(100_000).fill(0) });
  await put("node_modules/mid/index.js", 'module.exports = require("addon");');
  await put("node_modules/addon/package.json", { name: "addon" });
  await put("node_modules/addon/index.js", 'module.exports = "frozen";');
  const frozen = await stage();
  await put("node_modules/addon/index.js", 'module.exports = "changed";');
  assert.equal(await frozen.run(), "frozen");
});

const mid = { name: "mid", peerDependencies: { addon: "*" } };
const optional = { ...mid, peerDependenciesMeta: { addon: { optional: true } } };

async function peers(t: TestContext) {
  const files = await provider(t);
  await files.put("package.json", { dependencies: { mid: "*" } });
  await files.put("sample.cjs", 'module.exports = () => `${require("mid")}`;');
  await files.put("node_modules/mid/package.json", optional);
  await files.put("node_modules/mid/index.js", `
    try { module.exports = require("addon"); }
    catch (error) {
      if (error.code !== "MODULE_NOT_FOUND") throw error;
      module.exports = "base";
    }
  `);
  return files;
}

test("缺少可选 peer 可以使用回退实现，必需 peer 缺件则拒绝托管", async t => {
  const { put, stage } = await peers(t);
  assert.equal(await (await stage()).run(), "base");
  await put("node_modules/mid/package.json", mid);
  await assert.rejects(stage(), /addon.*未安装/);
});

test("更换暂存目录不改变身份，peer 同版换件只影响新副本", async t => {
  const { put, stage } = await peers(t);
  await put("node_modules/addon/package.json", { name: "addon", version: "1.0.0" });
  await put("node_modules/addon/index.js", 'module.exports = "one";');
  const old = await stage();
  assert.deepEqual((await stage()).identity, old.identity);
  await put("node_modules/addon/index.js", 'module.exports = "two";');
  const current = await stage();
  assert.notDeepEqual(old.identity, current.identity);
  assert.equal(await old.run(), "one");
  assert.equal(await current.run(), "two");
});
