import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { checkLoads } from "../../plugins/build/compile.ts";
import { imports } from "../../plugins/build/imports.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("从入口跟到外置包，排除类型导入和内置模块", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const entry = await put("entry.ts", 'import "./child"; import type { T } from "types-only"; import "node:fs";');
  const child = await put("child.ts", 'import "@scope/pkg/sub";');
  const result = await imports({ root, files: [entry, entry] });
  assert.deepEqual(result.unknown, []);
  assert.deepEqual(result.imports, [{ from: entry, spec: "./child", to: child }, { from: child, spec: "@scope/pkg/sub" }]);
});

test("子目录的缺失导入不遮蔽入口同名的有效相对导入", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const entry = await put("entry.ts", 'import "./local"; import "./sub/child";');
  const local = await put("local.ts", 'import "transitive";');
  const child = await put("sub/child.ts", 'import "./local"; import "still-known";');
  const result = await imports({ root, files: [entry] });
  assert.deepEqual(result.unknown.map(item => item.file), [child]);
  assert.deepEqual(new Set(result.imports), new Set([
    { from: entry, spec: "./local", to: local }, { from: entry, spec: "./sub/child", to: child },
    { from: local, spec: "transitive" }, { from: child, spec: "still-known" },
  ]));
});

test("成功构建仍报告变量加载，不把源码中的变量值当成包名", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("entry.tsx", 'import "present"; const name = "SOURCE_SECRET"; import(name);');
  const result = await imports({ root, files: [file] });
  assert.deepEqual(result.imports, [{ from: file, spec: "present" }]);
  assert.deepEqual(result.unknown.map(item => item.file), [file]);
  assert(!JSON.stringify(result).includes("SOURCE_SECRET"));
});

test("宿主传入的 URL 可通过打包检查，但审阅不能由此确定加载目标", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("host.ts", 'import { pathToFileURL } from "node:url"; export const load = file => import(pathToFileURL(file).href);');
  await checkLoads(file, false);
  const result = await imports({ root, files: [file] });
  assert.deepEqual(result.imports, []);
  assert.deepEqual(result.unknown.map(item => item.file), [file]);
});

test("越过 root 的本地目标作为证据返回，但不报告其发出的导入", async t => {
  const { file, put } = await projectWorkspace(t);
  const entry = await put("project/entry.js", 'import "../outside.js";');
  const outside = await put("outside.js", 'import "outside-package";');
  const result = await imports({ root: file("project"), files: [entry] });
  assert.deepEqual(result.imports, [{ from: entry, spec: "../outside.js", to: outside }]);
  assert.deepEqual(result.unknown, []);
});

test("排除 CommonJS 包装器，不把缺失的可选模块或文件 URL 当成包", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const entry = await put("entry.cjs", 'require("pkg");');
  const optional = await put("optional.cjs", 'try { require("./absent"); } catch {}');
  const url = await put("url.ts", `import "${pathToFileURL(root).href}/absent.ts";`);
  const result = await imports({ root, files: [entry, optional, url] });
  assert.deepEqual(result.imports, [{ from: entry, spec: "pkg" }]);
  assert.deepEqual(new Set(result.unknown.map(item => item.file)), new Set([optional, url]));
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

test("拒绝相对输入；空列表不构建，工作目录不可用时逐入口返回未知", async t => {
  const { file } = await projectWorkspace(t);
  const root = file("missing");
  await assert.rejects(imports({ root, files: ["entry.tsx"] }), /绝对路径/);
  await assert.rejects(imports({ root: ".", files: [] }), /绝对路径/);
  assert.deepEqual(await imports({ root, files: [] }), { imports: [], unknown: [] });
  const files = [file("a.ts"), file("b.ts")];
  const result = await imports({ root, files });
  assert.deepEqual(result.imports, []);
  assert.deepEqual(result.unknown.map(item => item.file), files);
});
