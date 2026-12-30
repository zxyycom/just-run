import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { authorCommand } from "../../plugins/build/author.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { object, type Json } from "../../plugins/contracts/values.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

const entry = join(import.meta.dirname, "../../jr.yaml");

async function fixture(t: TestContext, declaration: Json) {
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("tool/jr.yaml", declaration);
  async function check(...args: string[]) {
    const result = await authorCommand(entry, "boundaries", [file("tool"), ...args]);
    assert(object(result));
    const { outside, undeclared, internal, unexported, unknown } = result;
    assert(Array.isArray(outside) && Array.isArray(undeclared) && Array.isArray(internal)
      && Array.isArray(unexported) && Array.isArray(unknown));
    return { file: result.file, analyzed: result.analyzed, outside, undeclared, internal, unexported, unknown };
  }
  return { file, put, manifest, check };
}

test("声明穿过目录链接，即使末端缺失也算越界；项目内缺文件只待核实", async t => {
  const { check, file, put, manifest } = await fixture(t, {
    plugins: {
      local: "./link/jr.yaml", dev: { package: "tester", dev: true },
      optional: { package: "addon" }, remote: { package: "absent" },
    },
    resources: { call: "./link/missing.mjs#prepare" },
    exports: { actions: { run: { module: "./main.ts" } } },
  });
  const target = await put("tool-shared/jr.yaml", {});
  await symlink(file("tool-shared"), file("tool/link"), "junction");
  await put("tool/package.json", { devDependencies: { tester: "*" }, optionalDependencies: { addon: "*" } });
  const result = await check();
  assert.partialDeepStrictEqual(result, { file: manifest, analyzed: false });
  assert.deepEqual(new Set(result.outside), new Set([
    { from: "/plugins/local", target, phase: "runtime" },
    { from: "/resources/call", target: file("tool-shared/missing.mjs"), phase: "build" },
  ]));
  assert.deepEqual(result.undeclared, [{ from: "/plugins/remote/package", package: "absent", phase: "runtime" }]);
  assert.deepEqual(result.unknown.map(item => item.file), [file("tool/main.ts")]);
});

test("只在 --imports 下追踪循环：按用途传播到实际导入者，不把外部包算给本项目", async t => {
  const { file, put, check } = await fixture(t, {
    plugins: { dev: { module: "./main.ts", dev: true } },
    resources: { call: "./prepare.ts#prepare" },
    exports: { actions: { run: { module: "./main.ts" } } },
  });
  await put("tool/package.json", { devDependencies: { tester: "*" } });
  await put("tool/main.ts", 'import "./lib.ts";');
  const prepare = await put("tool/prepare.ts", `
    import "./lib.ts";
    import { createRequire } from "node:module";
    createRequire(import.meta.url).resolve("@scope/missing/package.json");
  `);
  const lib = await put("tool/lib.ts", `
    import "./main.ts";
    import "./link/external.mjs";
    import "tester";
    import(process.argv[2]);
  `);
  const target = await put("tool-shared/external.mjs", 'import "unrelated";');
  await symlink(file("tool-shared"), file("tool/link"), "junction");

  const declarations = await check();
  assert.equal(declarations.analyzed, false);
  assert.deepEqual(declarations.outside, []);
  assert.deepEqual(declarations.undeclared, []);
  assert.deepEqual(declarations.unknown, []);
  const result = await check("--imports");
  assert.equal(result.analyzed, true);
  assert.deepEqual(new Set(result.outside), new Set(["runtime", "build", "dev"].map(phase => ({ from: lib, target, phase }))));
  assert.deepEqual(new Set(result.undeclared), new Set([
    { from: lib, package: "tester", phase: "runtime" },
    { from: prepare, package: "@scope/missing", phase: "build" },
  ]));
  assert.equal(result.unknown.length, 2);
  assert.deepEqual(new Set(result.unknown), new Set([
    { file: lib, reason: "无法确定动态 import 的目标" },
    { file: lib, reason: "无法核对目标包导出：" + target },
  ]));
});

test("相对导入按实际文件查公开别名，私有、未知和公开的目标都保留越界记录", async t => {
  const { put, check, file } = await fixture(t, { plugins: { local: "./main.ts" } });
  const main = await put("tool/main.ts", `
    import "../other/src/public.js";
    import "../other/private.js";
    import "../other/nested/private.js";
  `);
  await put("other/package.json", { exports: { "./api": "./alias/public.js" } });
  const publicFile = await put("other/src/public.js", "");
  await symlink(file("other/src"), file("other/alias"), "junction");
  const privateFile = await put("other/private.js", "");
  await put("other/nested/package.json", { exports: { import: "./private.js" } });
  const nested = await put("other/nested/private.js", "");
  const result = await check("--imports");
  const targets = [publicFile, privateFile, nested];
  assert.deepEqual(new Set(result.outside), new Set(targets.map(target => ({ from: main, target, phase: "runtime" }))));
  assert.deepEqual(result.internal, [{ from: main, target: privateFile, phase: "runtime" }]);
  assert.deepEqual(result.unknown, [{ file: main, reason: "无法核对目标包导出：" + nested }]);
});

test("Node 导出只将项目内实现交给分析器一次，不传声明文件和指向项目外的链接", async t => {
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("tool/jr.yaml", {});
  const main = await put("tool/index.ts", "");
  await put("tool/index.d.ts", "");
  await put("outside/main.ts", "");
  await symlink(file("outside"), file("tool/link"), "junction");
  await put("tool/package.json", {
    exports: { ".": "./link/main.ts", "./api": "./index.ts", "./alias": "./index.ts", "./types": "./index.d.ts" },
    devDependencies: { "dev-only": "*" },
  });

  // 分析器会自行去重并过滤项目外来源，必须在调用处核对入口。
  const { registry } = await loadActions(join(import.meta.dirname, "../../plugins/extensions/project-review/jr.yaml"));
  registry.set("references", { version: "local", readOnly: true, plugin: { default: () => [] } });
  const calls: Json[] = [];
  function analyze(input: Json) {
    calls.push(input);
    return { imports: [{ from: main, spec: "dev-only" }], unknown: [] };
  }
  registry.set("imports", { version: "local", readOnly: true, plugin: { default: analyze } });
  const result = await runAction("review", {
    invocation: manifest, references: { $references: {} }, imports: { $imports: {} },
  }, registry);
  assert.deepEqual(calls, [{ root: file("tool"), files: [main] }]);
  assert(object(result));
  assert.deepEqual(result.undeclared, [{ from: main, package: "dev-only", phase: "runtime" }]);
});

test("源码按最近包的声明和同名依赖导出核对，清单引用仍查 JR 根", async t => {
  const { put, check } = await fixture(t, {
    plugins: { root: { package: "root-only" }, local: "./main.ts" },
  });
  await put("tool/package.json", { dependencies: { "root-only": "*", shared: "*" } });
  await put("tool/node_modules/shared/package.json", { exports: { "./root": "./root.js" } });
  const root = await put("tool/main.ts", `
    import "root-only";
    import "child-only";
    import "shared/root";
    import "./child/src/main.ts";
  `);
  await put("tool/child/package.json", { dependencies: { "child-only": "*", shared: "*" } });
  await put("tool/child/node_modules/shared/package.json", { exports: { "./child": "./child.js" } });
  const child = await put("tool/child/src/main.ts", `
    import "root-only";
    import "child-only";
    import "shared/child";
    import "shared/root";
  `);
  const result = await check("--imports");
  assert.deepEqual(new Set(result.undeclared), new Set([
    { from: root, package: "child-only", phase: "runtime" },
    { from: child, package: "root-only", phase: "runtime" },
  ]));
  assert.deepEqual(result.unexported, [{ from: child, spec: "shared/root", phase: "runtime" }]);
  assert.deepEqual(result.unknown, []);
});
