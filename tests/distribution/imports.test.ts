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

test("固定解析按真实绑定收集，跳过遮蔽、注释、字符串和内置模块，不放宽构建检查", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("factory.ts", `
    import { createRequire as make } from "node:module";
    // make(import.meta.url).resolve("comment");
    const text = 'make(import.meta.url).resolve("string")';
    const loader = make(import.meta.url) as NodeRequire;
    export type Resolve = typeof loader.resolve;
    export type { loader };
    function shadow(loader, make) {
      loader.resolve("shadowed");
      make(import.meta.url).resolve("not-a-tool");
    }
    const api = { createRequire() {} };
    const { createRequire: local } = api;
    api.createRequire();
    local();
    loader.resolve("node:path");
    loader.resolve("@scope/tool/sub", { paths: [import.meta.dirname, project] });
    loader("direct-load");
    make(import.meta.url).resolve("fixed-tool");
  `);
  const result = await imports({ root, files: [file] });
  assert.deepEqual(new Set(result.imports), new Set([
    { from: file, spec: "@scope/tool/sub" }, { from: file, spec: "direct-load" }, { from: file, spec: "fixed-tool" },
  ]));
  assert.deepEqual(result.unknown, []);
  await assert.rejects(checkLoads(file, false), /createRequire/);
  await assert.rejects(checkLoads(file, true, "library"), /createRequire/);
});

test("同文件保留固定解析和各类未知加载，不推断变量值或返回源码", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("mixed.ts", `
    import { createRequire } from "node:module";
    const require = createRequire(import.meta.url);
    const compiler = require.resolve("tool/api", { paths: [project, import.meta.dirname] });
    const name = process.env.SOURCE_SECRET;
    require(compiler);
    import(name);
    require.resolve(name);
    createRequire(import.meta.url).resolve("other/" + name);
    createRequire(import.meta.url).resolve("tool/api");
    createRequire(import.meta.url).resolve("./local");
  `);
  const result = await imports({ root, files: [file] });
  assert.deepEqual(result.imports, [{ from: file, spec: "tool/api" }]);
  assert.deepEqual(new Set(result.unknown), new Set([
    { file, reason: "无法确定动态 import 的目标" },
    { file, reason: "无法确定动态 require 的目标" },
    { file, reason: "无法解析导入目标" },
  ]));
  assert(!JSON.stringify(result).includes("SOURCE_SECRET"));
});

test("不把来源不明的解析器当成固定包依赖，仍检查同文件其他加载", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("dynamic.ts", `
    import { createRequire } from "node:module";
    createRequire(base).resolve("not-proven");
    require(process.env.SOURCE_SECRET);
  `);
  const result = await imports({ root, files: [file] });
  assert.deepEqual(result.imports, []);
  assert.deepEqual(new Set(result.unknown), new Set([
    { file, reason: "无法确定 createRequire 的依赖" },
    { file, reason: "无法确定动态 require 的目标" },
  ]));
  assert(!JSON.stringify(result).includes("SOURCE_SECRET"));
});

test("全局 require.resolve 保留本地目标，补查搜索选项和方括号调用，排除同名参数", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const local = await put("local.cjs", 'require("transitive");');
  const file = await put("entry.cjs", `
    require.resolve("./local.cjs");
    require.resolve("with-options", { paths: [project] });
    require["resolve"]("by-key");
    function shadow(require) { require.resolve("not-a-tool", {}); require["resolve"](name); }
  `);
  const result = await imports({ root, files: [file] });
  assert.deepEqual(result.unknown, []);
  assert.deepEqual(new Set(result.imports), new Set([
    { from: file, spec: "./local.cjs", to: local }, { from: local, spec: "transitive" },
    { from: file, spec: "with-options" }, { from: file, spec: "by-key" },
  ]));
});

test("未追踪的工厂保留待查，CommonJS 动态加载不被同文件固定引用掩盖", async t => {
  const { path: root, put } = await projectWorkspace(t);
  const file = await put("factory.cjs", `
    const { createRequire: make } = require("node:module");
    make(__filename).resolve("unverified");
    (require.resolve)("known");
    require(process.env.SOURCE_SECRET);
    import(process.env.SOURCE_SECRET);
  `);
  const namespace = await put("namespace.mjs", `
    import * as Module from "node:module";
    Module["createRequire"](import.meta.url).resolve("unverified");
  `);
  const dynamic = await put("dynamic.cjs", 'require["resolve"](process.env.SOURCE_SECRET);');
  const joined = await put("joined.cjs", 'require.resolve("SOURCE_SECRET" + "/api");');
  const missing = await put("optional.cjs", 'try { require.resolve("./absent"); } catch {}');
  const result = await imports({ root, files: [file, namespace, dynamic, joined, missing] });
  assert.deepEqual(result.imports, [{ from: file, spec: "known" }]);
  assert.deepEqual(new Set(result.unknown), new Set([
    { file, reason: "无法确定 createRequire 的依赖" },
    { file: namespace, reason: "无法确定 createRequire 的依赖" },
    { file: dynamic, reason: "无法确定动态 require 的目标" },
    { file: joined, reason: "无法确定动态 require 的目标" },
    { file: missing, reason: "无法解析导入目标" },
    { file, reason: "无法确定动态 require 的目标" },
    { file, reason: "无法确定动态 import 的目标" },
  ]));
  assert(!JSON.stringify(result).includes("SOURCE_SECRET"));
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
