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
    return async () => (await import(pathToFileURL(entry).href)).default();
  }
  return { put, stage };
}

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
  assert.equal(await frozen(), "frozen");
});

test("托管时只允许可选 peer 缺席", async t => {
  const { put, stage } = await provider(t);
  const mid = { name: "mid", peerDependencies: { addon: "*" } };
  await put("package.json", { dependencies: { mid: "*" } });
  await put("sample.cjs", 'module.exports = () => require("mid");');
  await put("node_modules/mid/index.js", 'module.exports = "base";');
  await put("node_modules/mid/package.json", { ...mid, peerDependenciesMeta: { addon: { optional: true } } });
  await stage();
  await put("node_modules/mid/package.json", mid);
  await assert.rejects(stage(), /addon.*未安装/);
});
