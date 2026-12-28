import assert from "node:assert/strict";
import { rename } from "node:fs/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { emitModules } from "../../scripts/node-modules.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("移走源码后按需加载同名入口，私有子路径和 CommonJS 依赖可用，普通字符串不变", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("src/package.json", { type: "module", dependencies: { "@demo/tools": "link:./tools" } });
  await put("src/tools/package.json", {
    name: "@demo/tools", private: true, exports: { "./answer": "./lib/read.cts" },
  });
  await put("src/tools/lib/read.cts", 'const value: number = require("./value.cts"); module.exports = value + 1;');
  await put("src/tools/lib/value.cts", "module.exports = 41;");
  await put("src/check/index.ts", `
    import { createRequire } from "node:module";
    const entry = import.meta.resolve("@demo/tools/answer");
    const load = createRequire(import.meta.url);
    const require = (label: string) => label;
    export const run = async () => [(await import(entry)).default, load("@demo/tools/answer"), require("@demo/tools/answer")];
  `);
  await put("src/upload/index.ts", `
    import { readFileSync } from "node:fs";
    const label: string = readFileSync(new URL("./label.txt", import.meta.url), "utf8");
    export const run = () => label;
  `);
  await put("src/main.ts", `
    export const check = async () => (await import("./check/index.ts")).run();
    export const upload = async () => (await import("./upload/index.ts")).run();
    export const example = "./upload/index.ts";
  `);

  const out = "app/node_modules/demo";
  await put(out + "/package.json", { type: "module" });
  assert.deepEqual(await emitModules(file("src"), file(out), ["main.ts"]), {});
  await rename(file("src"), file("retired"));
  const app = await import(pathToFileURL(file(out + "/main.js")).href);
  assert.equal(app.example, "./upload/index.ts");
  assert.deepEqual(await app.check(), [42, 42, "@demo/tools/answer"]);
  // 只有现在才提供 upload 初始化所需的资源，提前加载会让 check 也失败。
  await put(out + "/upload/label.txt", "uploaded");
  assert.equal(await app.upload(), "uploaded");
});

test("各包须自行声明运行依赖，同名外置依赖只在版本一致时合并", async t => {
  const { file, put } = await projectWorkspace(t);
  const entries = ["one/index.ts", "two/index.ts"];
  for (const dir of ["one", "two"]) {
    await put("src/" + dir + "/package.json", { dependencies: { shared: "1.0.0" } });
    await put("src/" + dir + "/index.ts", 'import "shared";');
  }
  assert.deepEqual(await emitModules(file("src"), file("same"), entries), { shared: "1.0.0" });
  await put("src/two/package.json", { dependencies: { shared: "2.0.0" } });
  await assert.rejects(emitModules(file("src"), file("conflict"), entries), /shared.*版本冲突/);
  // 已从 one 收集同版依赖，也不能让 two 只声明开发依赖。
  await put("src/two/package.json", { devDependencies: { shared: "1.0.0" } });
  await assert.rejects(emitModules(file("src"), file("dev-only"), entries), /two[/\\]package\.json.*未声明运行依赖 shared/);
});
