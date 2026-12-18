// node workflows/host-dependencies.ts：只在临时目录验证候选收集及其冻结副本。
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { hostedFiles } from "../src/hosted-files.ts";
import { readProjectDefinition } from "../src/manifest.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr dependencies-"));
process.env.JR_HOME = join(lab.path, "home");
const root = join(lab.path, "provider");
const owner = await readProjectDefinition(join(root, "jr.yaml"), {});
async function put(path: string, data: unknown) {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, typeof data === "string" ? data : JSON.stringify(data));
}
let next = 0;
async function stage() {
  const files = hostedFiles(join(lab.path, String(next++)));
  const entry = await files.stage(owner, "./sample.cjs");
  return { identity: files.identity(), run: async () => (await import(pathToFileURL(entry).href)).default() };
}

await put("package.json", { dependencies: { mid: "*" } });
const mid = { name: "mid", peerDependencies: { addon: "*" } };
const optional = { ...mid, peerDependenciesMeta: { addon: { optional: true } } };
await put("node_modules/mid/package.json", optional);
await put("node_modules/mid/index.js", `
  try { module.exports = require("addon"); }
  catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    module.exports = "base";
  }
`);
await put("label/package.json", { main: "value" });
await put("label/value.json", '"A"');
await put("sample.cjs", [
  'if (true) /require("not-a-package")/.test("");',
  'module.exports = () => `${require("mid")}-${/[}]/.test("}") ? `${require("./label")}` : ""}`;',
].join("\n"));
const first = await stage();
await put("label.js", 'module.exports = "B";');
assert.equal(await (await stage()).run(), "base-B", "重载时新文件优先于原目录入口");
assert.equal(await first.run(), "base-A");

await put("node_modules/mid/package.json", mid);
await assert.rejects(stage(), /addon 未安装/);
await put("node_modules/mid/package.json", optional);
await put("node_modules/addon/package.json", { name: "addon", version: "1.0.0" });
await put("node_modules/addon/index.js", 'module.exports = "one";');
const old = await stage();
assert.deepEqual((await stage()).identity, old.identity, "同一安装内容换暂存目录仍应认作原实现");
await put("node_modules/addon/index.js", 'module.exports = "two";');
const current = await stage();
assert.notDeepEqual(old.identity, current.identity);
assert.equal(await old.run(), "one-B");
assert.equal(await current.run(), "two-B");

await put("sample.cjs", 'require("./label"); module.exports = () => import("./label");');
await assert.rejects(stage(), /[\\/]label：.*普通文件/, "动态 import 不沿用同名 require 的扩展名补全");
console.log("可选和必需 peer、同版换件、模板插值、CommonJS 文件和目录优先级、ESM 精确路径通过");
