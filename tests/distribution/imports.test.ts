import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { checkLoads } from "../../plugins/build/compile.ts";
import { imports } from "../../plugins/build/imports.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("缺失导入按来源隔离，仍跟到同名本地模块和根外目标，但不跟进根外包", async t => {
  const { file, put } = await projectWorkspace(t);
  const entry = await put("project/entry.ts", 'import "./local"; import "./sub/child"; import "../outside.js";');
  const local = await put("project/local.ts", 'import type { T } from "types-only"; import "node:fs"; import "@scope/pkg/sub";');
  const child = await put("project/sub/child.ts", 'import "./local"; import "still-known";');
  const outside = await put("outside.js", 'import "outside-package";');
  const result = await imports({ root: file("project"), files: [entry] });
  assert.deepEqual(result.unknown.map(item => item.file), [child]);
  assert.deepEqual(new Set(result.imports), new Set([
    { from: entry, spec: "./local", to: local }, { from: entry, spec: "./sub/child", to: child },
    { from: entry, spec: "../outside.js", to: outside },
    { from: local, spec: "@scope/pkg/sub" }, { from: child, spec: "still-known" },
  ]));
});

test("宿主传入的 URL 可通过打包检查，但审阅不能由此确定加载目标", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("host.ts", 'import { pathToFileURL } from "node:url"; export const load = file => import(pathToFileURL(file).href);');
  await checkLoads(file, false);
  const result = await imports({ root, files: [file] });
  assert.deepEqual(result.imports, []);
  assert.deepEqual(result.unknown.map(item => item.file), [file]);
});

test("按 createRequire 的绑定和基址认定包名；解析到的变量仍是未知加载，不能打包", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("factory.ts", `
    import { createRequire as make } from "node:module";
    const load = make(import.meta.url);
    function shadow(load, make) {
      load.resolve("shadowed");
      make(import.meta.url).resolve("not-a-tool");
    }
    load.resolve("node:path");
    const compiler = load.resolve("@scope/tool/sub", { paths: [import.meta.dirname, project] });
    load(compiler);
    load("direct-load");
    make(import.meta.url).resolve("fixed-tool");
  `);
  const dynamic = await put("dynamic.tsx", `
    import { createRequire } from "node:module";
    createRequire(base).resolve("not-proven");
  `);
  const result = await imports({ root, files: [file, dynamic] });
  assert.deepEqual(new Set(result.imports), new Set([
    { from: file, spec: "@scope/tool/sub" }, { from: file, spec: "direct-load" }, { from: file, spec: "fixed-tool" },
  ]));
  assert.deepEqual(new Set(result.unknown.map(item => item.file)), new Set([file, dynamic]));
  await assert.rejects(checkLoads(file, false), /createRequire/);
  await assert.rejects(checkLoads(dynamic, true, "library"), /createRequire/);
});

test("不执行模块和构建宏；失败只影响相关入口且不返回源码", async t => {
  const { path: root, file, put } = await projectWorkspace(t);
  const marker = file("ran");
  await put("macro.ts", `import { writeFileSync } from "node:fs";
    export function mark() { writeFileSync(${JSON.stringify(marker)}, "ran"); return 1; }`);
  const entry = await put("entry.ts", 'import { mark } from "./macro.ts" with { type: "macro" }; console.log(mark(), "SOURCE_SECRET");');
  const good = await put("good.ts", `import "pkg"; import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(marker)}, "ran");`);
  const result = await imports({ root, files: [entry, good] });
  await assert.rejects(readFile(marker), { code: "ENOENT" });
  assert.deepEqual(result.imports, [{ from: good, spec: "pkg" }]);
  assert.deepEqual(result.unknown.map(item => item.file), [entry]);
  assert(!JSON.stringify(result).includes("SOURCE_SECRET"));
});

test("工作目录不可用时逐入口返回未知", async t => {
  const { file } = await projectWorkspace(t);
  const root = file("missing");
  const files = [file("a.ts"), file("b.ts")];
  const result = await imports({ root, files });
  assert.deepEqual(result.imports, []);
  assert.deepEqual(result.unknown.map(item => item.file), files);
});
