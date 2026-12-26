import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { authorCommand } from "../../plugins/build/author.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

const entry = join(import.meta.dirname, "../../jr.yaml");

async function fixture(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("tool/jr.yaml", {});
  async function check(...args: string[]) {
    const result = await authorCommand(entry, "boundaries", [file("tool"), ...args]);
    assert(result && typeof result === "object" && "outside" in result && Array.isArray(result.outside)
      && "undeclared" in result && Array.isArray(result.undeclared)
      && "internal" in result && Array.isArray(result.internal)
      && "unexported" in result && Array.isArray(result.unexported)
      && "unknown" in result && Array.isArray(result.unknown));
    return { ...result, outside: result.outside, undeclared: result.undeclared,
      internal: result.internal, unexported: result.unexported, unknown: result.unknown };
  }
  return { file, put, manifest, check };
}

test("只查声明也核对直接包；缺失的内部文件待核实，普通示例不是引用", async t => {
  const { check, file, put, manifest } = await fixture(t);
  await put("tool/jr.yaml", {
    plugins: { local: "../other/jr.yaml", extra: { package: "tester", dev: true }, remote: { package: "absent" } },
    resources: { call: "../prepare.mjs#prepare" },
    exports: { actions: { run: { module: "./main.ts", example: "../not-an-entry" } } },
  });
  await put("tool/package.json", { devDependencies: { tester: "*" } });
  const result = await check();
  assert.partialDeepStrictEqual(result, { file: manifest, analyzed: false });
  assert.deepEqual(new Set(result.outside), new Set([
    { from: "/plugins/local", target: file("other/jr.yaml"), phase: "runtime" },
    { from: "/resources/call", target: file("prepare.mjs"), phase: "build" },
  ]));
  assert.deepEqual(result.undeclared, [{ from: "/plugins/remote/package", package: "absent", phase: "runtime" }]);
  assert.deepEqual(result.unknown.map(item => item.file), [file("tool/main.ts")]);
});

test("清单引用兼容旧回调的 project，与 manifest 同样报告越界，其他未知种类仍被拒绝", async t => {
  const { file, manifest } = await fixture(t);
  const { registry } = await loadActions(join(import.meta.dirname, "../../plugins/extensions/project-review/jr.yaml"));
  const target = file("other/jr.yaml");
  function check(kind: string) {
    const ref = { field: "/plugins/local", path: target, kind, phase: "runtime" };
    registry.set("references", { version: "local", readOnly: true, plugin: { default: () => [ref] } });
    return runAction("review", { invocation: manifest, references: { $references: {} } }, registry);
  }
  const current = await check("manifest");
  assert.partialDeepStrictEqual(current, { outside: [{ from: "/plugins/local", target, phase: "runtime" }] });
  assert.deepEqual(await check("project"), current);
  await assert.rejects(check("native"), /回调返回\/0\/kind.*resultSchema/);
});

test("共享循环按阶段追踪到实际导入者，越界后不把外部包算给本项目", async t => {
  const { file, put, check } = await fixture(t);
  await put("tool/jr.yaml", {
    plugins: { extra: { module: "./helper.ts", dev: true } },
    resources: { call: "./helper.ts#prepare" },
    exports: { actions: { run: { module: "./main.ts" } } },
  });
  await put("tool/package.json", { dependencies: { "@scope/pkg": "*" }, devDependencies: { tester: "*" } });
  await put("tool/main.ts", 'import "./lib.ts"; throw new Error("审阅不应执行目标");');
  await put("tool/helper.ts", 'import "./lib.ts";');
  const lib = await put("tool/lib.ts", `
    import "./helper.ts";
    import "./link/external.mjs";
    import "@scope/pkg/sub";
    import "tester";
    import(process.argv[2]);
  `);
  const target = await put("tool-shared/external.mjs", 'import "unrelated";');
  await symlink(file("tool-shared"), file("tool/link"), "junction");
  const declarations = await check();
  assert.partialDeepStrictEqual(declarations, { analyzed: false });
  assert.deepEqual(declarations.outside, []);
  assert.deepEqual(declarations.undeclared, []);
  assert.deepEqual(declarations.unknown, []);
  const result = await check("--imports");
  assert.partialDeepStrictEqual(result, { analyzed: true });
  assert.deepEqual(new Set(result.outside), new Set(["runtime", "build", "dev"].map(phase => ({ from: lib, target, phase }))));
  assert.deepEqual(result.undeclared, [{ from: lib, package: "tester", phase: "runtime" }]);
  assert.deepEqual(new Set(result.unknown), new Set([
    { file: lib, reason: "无法确定动态 import 的目标" },
    { file: lib, reason: "无法核对包导出：@scope/pkg/sub" },
    { file: lib, reason: "无法核对目标包导出：" + target },
  ]));
  assert.equal(result.unknown.length, 3);
});

test("包内别名不是 npm 包名", async t => {
  const { check, put } = await fixture(t);
  await put("tool/jr.yaml", { exports: { actions: { run: { module: "./main.ts" } } } });
  const main = await put("tool/main.ts", 'import "#alias"; import "#other";');
  await put("tool/package.json", {});
  const result = await check("--imports");
  assert.deepEqual(result.undeclared, []);
  assert.deepEqual(result.unknown.map(item => item.file), [main]);
});

test("无包清单不能认定漏声明，错误清单指出出错文件，合法的可选依赖计入声明", async t => {
  const { put, check } = await fixture(t);
  await put("tool/jr.yaml", { plugins: { local: { package: "@scope/pkg" } } });
  const result = await check();
  assert.deepEqual(result.undeclared, []);
  assert.deepEqual(result.unknown.map(item => item.file), ["/plugins/local/package"]);
  await put("tool/package.json", "{");
  await assert.rejects(check(), /package\.json/);
  await put("tool/package.json", { optionalDependencies: { "@scope/pkg": "*" } });
  const optional = await check();
  assert.deepEqual(optional.undeclared, []);
  assert.deepEqual(optional.unknown, []);
});

test("目录链接越界时，即使末端缺失也要提示；同前缀目录不是子目录", async t => {
  const { file, put, check } = await fixture(t);
  await put("tool-shared/page.md", "# sample");
  await symlink(file("tool-shared"), file("tool/help"), "junction");
  await put("tool/jr.yaml", { resources: ["./help/page.md", "./help/missing.md"] });
  const result = await check();
  assert.deepEqual(new Set(result.outside.map(item => item.target)), new Set([
    file("tool-shared/page.md"), file("tool-shared/missing.md"),
  ]));
});

test("作者参数不接受空目标、额外路径或未知选项", async t => {
  const { check } = await fixture(t);
  await assert.rejects(check("another"), /用法/);
  await assert.rejects(check("--typo"), /--typo/);
  await assert.rejects(authorCommand(entry, "boundaries", [""]), /用法/);
});

test("请求直接指定清单必须用绝对路径，传入导入回调即启用；作者命令缺少回调时不能强行启用", async t => {
  const { put, manifest } = await fixture(t);
  const project = await put("audit/jr.yaml", {
    plugins: {
      audit: { module: join(import.meta.dirname, "../../plugins/extensions/project-review/jr.yaml"), dev: true },
      query: { module: join(import.meta.dirname, "../../plugins/declarations/jr.yaml"), dev: true },
      builder: { module: join(import.meta.dirname, "../../plugins/distribution/jr.yaml"), dev: true },
    },
    commands: { boundaries: "./check.yaml" },
  });
  const run = (invocation: unknown, imports?: unknown) => put("audit/check.yaml", {
    run: { "$audit.review": { invocation, references: { "$query.references": {} }, imports } },
  });
  await run({ $input: {} });
  await assert.rejects(authorCommand(project, "boundaries", ["--imports"]), /--imports/);
  await run("jr.yaml");
  await assert.rejects(authorCommand(project, "boundaries", []), /绝对路径/);
  await put("tool/jr.yaml", { plugins: { local: "./main.ts" } });
  const main = await put("tool/main.ts", 'import "absent/sub";');
  await put("tool/package.json", {});
  await run(manifest);
  assert.deepEqual(await authorCommand(project, "boundaries", []), { file: manifest, analyzed: false, outside: [], undeclared: [], internal: [], unexported: [], unknown: [] });
  await run(manifest, { "$builder.imports": {} });
  assert.partialDeepStrictEqual(await authorCommand(project, "boundaries", []), {
    file: manifest, analyzed: true, undeclared: [{ from: main, package: "absent", phase: "runtime" }],
  });
  const legacy = { project: { $input: {} }, references: { "$query.references": {} } };
  await put("audit/check.yaml", { run: { "$audit.review": legacy } });
  assert.partialDeepStrictEqual(await authorCommand(project, "boundaries", [manifest]), { file: manifest, analyzed: false });
  await put("audit/check.yaml", { run: { "$audit.review": { ...legacy, invocation: manifest } } });
  await assert.rejects(authorCommand(project, "boundaries", [manifest]), /oneOf|invocation.*project/);
});

test("相对导入按目标文件核对公开别名，证据不足仍保留目录外记录", async t => {
  const { put, check, file } = await fixture(t);
  await put("tool/jr.yaml", { plugins: { local: "./main.ts" } });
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
  assert.deepEqual(new Set(result.outside.map(item => item.target)), new Set([publicFile, privateFile, nested]));
  assert.deepEqual(result.internal, [{ from: main, target: privateFile, phase: "runtime" }]);
  assert.deepEqual(result.unknown, [{ file: main, reason: "无法核对目标包导出：" + nested }]);
});

test("已声明的包与自身引用按导出键而非文件名核对，复杂映射和非普通子路径待核实", async t => {
  const { put, check } = await fixture(t);
  await put("tool/jr.yaml", { plugins: { local: "./main.ts" } });
  await put("tool/package.json", {
    name: "tool", exports: "./main.ts",
    dependencies: { "@scope/dep": "*", complex: "*", legacy: "*", broken: "*", invalid: "*" },
  });
  await put("tool/node_modules/@scope/dep/package.json", { exports: { "./api": "./public.js" } });
  await put("tool/node_modules/complex/package.json", { exports: { "./*": "./src/*.js" } });
  await put("tool/node_modules/legacy/package.json", { main: "./index.js" });
  await put("tool/node_modules/broken/package.json", "{");
  await put("tool/node_modules/invalid/package.json", { exports: { ".": "./../outside.js" } });
  const main = await put("tool/main.ts", `
    import "tool/private";
    import "@scope/dep";
    import "@scope/dep/api";
    import "@scope/dep/public.js";
    import "@scope/dep/src/../api";
    import "complex/anything";
    import "legacy/sub";
    import "broken/sub";
    import "invalid/sub";
  `);
  const result = await check("--imports");
  assert.deepEqual(result.undeclared, []);
  assert.deepEqual(new Set(result.unexported), new Set(["tool/private", "@scope/dep", "@scope/dep/public.js"].map(spec => ({
    from: main, spec, phase: "runtime",
  }))));
  const uncertain = ["@scope/dep/src/../api", "complex/anything", "legacy/sub", "broken/sub", "invalid/sub"];
  assert.deepEqual(new Set(result.unknown), new Set(uncertain.map(spec => ({
    file: main, reason: "无法核对包导出：" + spec,
  }))));
});

test("Node 精确导出作为 runtime 入口，去重并提示无法确认的入口", async t => {
  const { put, file, check } = await fixture(t);
  await put("tool/jr.yaml", { plugins: { local: "./main.ts" } });
  const main = await put("tool/main.ts", 'import "missing";');
  const node = await put("tool/node.ts", 'import "dev-only";');
  await put("outside/main.ts", 'import "escaped";');
  await symlink(file("outside"), file("tool/link"), "junction");
  await put("tool/package.json", {
    exports: {
      ".": "./main.ts", "./alias": "./main.ts", "./node": "./node.ts",
      "./missing": "./generated.ts", "./link": "./link/main.ts",
    },
    devDependencies: { "dev-only": "*" },
  });
  const declarations = await check();
  assert.deepEqual(declarations.undeclared, []);
  assert.deepEqual(declarations.unknown, []);
  const result = await check("--imports");
  assert.deepEqual(new Set(result.undeclared), new Set([
    { from: main, package: "missing", phase: "runtime" },
    { from: node, package: "dev-only", phase: "runtime" },
  ]));
  assert.equal(result.undeclared.length, 2);
  assert.equal(result.unknown.length, 2);
  assert(result.unknown.every(item => item.file === file("tool/package.json")));
  await put("tool/package.json", { exports: { ".": { import: "./node.ts" } } });
  const conditional = await check("--imports");
  assert.deepEqual(conditional.undeclared, [{ from: main, package: "missing", phase: "runtime" }]);
  assert.deepEqual(conditional.unknown, [{ file: file("tool/package.json"), reason: "无法确定项目包导出入口" }]);
});

test("工具解析按引用阶段核对声明和子路径，同文件的动态加载仍待核实", async t => {
  const { put, check } = await fixture(t);
  await put("tool/jr.yaml", { resources: { call: "./prepare.ts#prepare" } });
  await put("tool/package.json", { devDependencies: { toolchain: "*" } });
  await put("tool/node_modules/toolchain/package.json", { exports: { "./api": "./api.js" } });
  const main = await put("tool/prepare.ts", `
    import { createRequire } from "node:module";
    const require = createRequire(import.meta.url);
    require("toolchain/api");
    const path = require.resolve("toolchain/private", { paths: [project, import.meta.dirname] });
    createRequire(import.meta.url).resolve("@scope/missing/package.json", { paths: [import.meta.dirname, project] });
    require(path);
    import(target);
  `);
  const result = await check("--imports");
  assert.deepEqual(result.undeclared, [{ from: main, package: "@scope/missing", phase: "build" }]);
  assert.deepEqual(result.unexported, [{ from: main, spec: "toolchain/private", phase: "build" }]);
  assert.deepEqual(new Set(result.unknown), new Set([
    { file: main, reason: "无法确定动态 require 的目标" },
    { file: main, reason: "无法确定动态 import 的目标" },
  ]));
});

test("没有 JR 动作时仍追踪 Node 实现，声明文件不产生运行依赖，无效路径不阻断其他入口", async t => {
  const { put, file, check } = await fixture(t);
  const main = await put("tool/index.ts", 'import "missing";');
  await put("tool/index.d.ts", 'import "types-only";');
  await put("tool/package.json", {
    exports: { ".": "./index.ts", "./types": "./index.d.ts", "./bad": "./index.ts/bad.ts" },
  });
  const result = await check("--imports");
  assert.deepEqual(result.undeclared, [{ from: main, package: "missing", phase: "runtime" }]);
  assert.deepEqual(result.unknown.map(item => item.file), [file("tool/package.json")]);
});

test("源码裸导入使用最近包作用域，清单包引用仍属于 JR 根并保留阶段", async t => {
  const { put, check } = await fixture(t);
  await put("tool/jr.yaml", {
    plugins: {
      root: { package: "root-only" },
      local: "./main.ts",
      dev: { module: "./child/main.ts", dev: true },
    },
  });
  await put("tool/package.json", { dependencies: { "root-only": "*", shared: "*" } });
  await put("tool/node_modules/shared/package.json", { exports: { "./root": "./root.js" } });
  const root = await put("tool/main.ts", 'import "root-only"; import "child-only"; import "./child/main.ts";');
  await put("tool/child/package.json", {
    dependencies: { "child-only": "*", shared: "*" }, devDependencies: { "dev-only": "*" },
  });
  await put("tool/child/node_modules/shared/package.json", { exports: { "./child": "./child.js" } });
  const main = await put("tool/child/main.ts", `
    import "root-only"; import "child-only"; import "dev-only";
    import "shared/child"; import "shared/root"; import "./nested/helper.ts";
  `);
  const helper = await put("tool/child/nested/helper.ts", 'import "child-only"; import "root-only";');
  const result = await check("--imports");
  assert.deepEqual(new Set(result.undeclared), new Set([
    { from: root, package: "child-only", phase: "runtime" },
    { from: main, package: "root-only", phase: "runtime" },
    { from: main, package: "root-only", phase: "dev" },
    { from: main, package: "dev-only", phase: "runtime" },
    { from: helper, package: "root-only", phase: "runtime" },
    { from: helper, package: "root-only", phase: "dev" },
  ]));
  assert.deepEqual(new Set(result.unexported), new Set(["runtime", "dev"].map(phase => ({
    from: main, spec: "shared/root", phase,
  }))));
  assert.deepEqual(result.unknown, []);
});

test("审阅根内找不到所属包时，源码导入待核实，不借用根外的声明", async t => {
  const { put, check } = await fixture(t);
  await put("package.json", { dependencies: { inherited: "*" } });
  await put("tool/jr.yaml", { plugins: { local: "./src/main.ts" } });
  const main = await put("tool/src/main.ts", 'import "inherited";');
  const result = await check("--imports");
  assert.deepEqual(result.undeclared, []);
  assert.deepEqual(result.unknown.map(item => item.file), [main]);
});
