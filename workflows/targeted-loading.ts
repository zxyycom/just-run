// node workflows/targeted-loading.ts：有意留出不可读的旁支，完整枚举必须发现它。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { preview, run } from "../plugins/just-run/local/index.ts";
import { validator } from "../plugins/schema/index.ts";
import { queryEntries } from "../src/discovery.ts";
import { invokeProject } from "../src/environment.ts";
import { readProjectDefinition } from "../src/manifest.ts";
import { listProject, loadProject, loadProjectRequest, projectLoader, selectAction } from "../src/project.ts";
import { runAction } from "../src/structured.ts";
import { helpExamples } from "./support/help.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-target-"));
process.env.JR_HOME = join(lab.path, "home");
async function put(path: string, value: unknown) {
  const file = join(lab.path, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, typeof value === "string" ? value : JSON.stringify(value));
  return file;
}

await test("帮助、详情与执行只走选中的命令；完整枚举仍检查缺件", async () => {
  const root = await put("jr.yaml", {
    plugins: { gone: "./missing.yaml", lib: "./lib/jr.yaml" },
    exports: { cli: {
      notes: { "count <text>": "./count.mjs#count" }, lookup: "lib#cli/read", part: "lib#/defs/part", other: "gone#cli/run",
      tools: { inspect: { module: "lib#cli/read" } },
    } },
  });
  await put("count.mjs", "export const count = ({text}) => text.trim().length;");
  await put("lib/jr.yaml", {
    plugins: { absent: "./unused.yaml", read: "./read.mjs" },
    defs: { part: { "get <id>": "$read" } },
    exports: { cli: { "read <id>": { call: "$read", help: "按编号读取", examples: [{ id: "A" }] }, skip: "absent#cli/show" } },
  });
  await put("lib/read.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default ({id}) => "lib:" + id;`);
  assert.equal((await invokeProject(["notes", "count", "hello"], root)).stdout, "5\n");
  const help = await invokeProject(["lookup", "--help"], root);
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /lookup <id>/);
  assert.deepEqual(helpExamples(help.stdout), [{ id: "A" }]);
  assert.partialDeepStrictEqual(await queryEntries("plugin", { name: "lookup" }, root),
    { help: "按编号读取", examples: [{ id: "A" }] });
  assert.match((await invokeProject(["tools", "inspect", "module", "--help"], root)).stdout, /inspect module <id>/);
  assert(!existsSync(join(lab.path, "lib/loaded")));
  assert.deepEqual(await invokeProject(["lookup", "A"], root), { stdout: "lib:A", stderr: "", exitCode: 0 });
  assert(existsSync(join(lab.path, "lib/loaded")), "实际执行应命中同一份导入探针");
  assert.equal((await invokeProject(["part", "get", "B"], root)).stdout, "lib:B");
  assert.equal((await invokeProject(["tools", "inspect", "module", "C"], root)).stdout, "lib:C");
  await assert.rejects(invokeProject(["unknown"], root), /找不到公开命令.*unknown/);
  await assert.rejects(listProject(root), /missing\.yaml/);
});

await test("最终名称判重包含本地私有动作和带前缀的依赖命令", async () => {
  const file = await put("shadow.yaml", {
    plugins: { count: "./private.mjs", kit: "./commands.yaml", unused: "./missing.yaml" },
    exports: { actions: { count: "./public.mjs" }, cli: { "kit.read": { call: "./own.mjs" } } },
  });
  await put("commands.yaml", { exports: { cli: { read: { call: "./read.mjs" } } } });
  await assert.rejects(queryEntries("plugin", { name: "count", kind: "action" }, file), /名称冲突.*count/);
  await assert.rejects(invokeProject(["kit.read", "--help"], file), /名称冲突.*kit\.read/);
});

await test("重叠别名分别匹配剩余名称与默认动作，两个命中仍冲突", async () => {
  const file = await put("overlap/app.yaml", { plugins: { a: "./lib.yaml", "a.a": "./lib.yaml" } });
  const owner = await readProjectDefinition(file);
  await put("overlap/run.mjs", "export default () => 42;");
  const lib = (actions: Record<string, string>) => put("overlap/lib.yaml", {
    defaultAction: "run", exports: { actions },
  });
  await lib({ run: "./run.mjs" });
  const target = "a.a";
  assert.equal((await selectAction(owner, target)).name, "run");
  assert.equal(await runAction(target, null, (await loadProject(owner, { target })).registry), 42);
  await lib({ run: "./run.mjs", a: "./run.mjs" });
  await assert.rejects(selectAction(owner, target), /名称冲突 a\.a/);
  await assert.rejects(loadProject(owner, { target }), /名称冲突 a\.a/);
});

await test("短别名沿用旧声明的未命中不能遮住长别名新读到的同名动作", async () => {
  const file = await put("revision/app.yaml", { plugins: {
    warm: "./via.yaml", a: "./via.yaml", "a.b": "./lib.yaml", "a.b.new": "./run.mjs",
  } });
  await put("revision/via.yaml", { plugins: { b: "./lib.yaml" } });
  await put("revision/run.mjs", "export default () => 42;");
  await put("revision/lib.yaml", { plugins: { old: "./run.mjs" } });
  const load = projectLoader(await readProjectDefinition(file));
  assert((await load("warm.b.old", null)).has("warm.b.old"));
  await put("revision/lib.yaml", { plugins: { old: "./run.mjs", new: "./run.mjs" } });
  await assert.rejects(load("a.b.new", null), /名称冲突 a\.b\.new/);
});

await test("复用未命中前检查子图是否经过新来路的祖先", async () => {
  const file = await put("miss/app.yaml", { plugins: { a: "./lib.yaml", "a.v": "./via.yaml" } });
  await put("miss/lib.yaml", { plugins: { "v.l": "./leaf.yaml" } });
  await put("miss/via.yaml", { plugins: { l: "./leaf.yaml" } });
  await put("miss/leaf.yaml", { plugins: { back: "./via.yaml" } });
  const target = "a.v.l.back.missing";
  const cycle = /项目循环依赖.*via\.yaml.*leaf\.yaml.*via\.yaml/;
  await assert.rejects(selectAction(await readProjectDefinition(file), target), cycle);
  await assert.rejects(loadProject(file, { target }), cycle);
});

await test("跨项目组合不能通过另一份请求绕过祖先项目检查", async () => {
  const file = await put("parent.yaml", {
    plugins: { child: "./child.yaml" }, exports: { actions: { route: "./outer.yaml", leaf: "./leaf.mjs" } },
  });
  await put("child.yaml", { plugins: { back: "./parent.yaml" }, exports: { actions: { wrap: "./inner.yaml" } } });
  await put("outer.yaml", "run: {$child.wrap: null}");
  await put("inner.yaml", "run: {$back.leaf: null}");
  await put("leaf.mjs", "export default () => 42");
  const load = projectLoader(await readProjectDefinition(file));
  await assert.rejects(load("route", null), /项目循环依赖.*parent\.yaml.*child\.yaml.*parent\.yaml/);
});

await test("已从直达路径查过的命令，换一条路径仍检查子树里的祖先", async () => {
  const file = await put("diamond/app.yaml", {
    plugins: { lib: "./lib.yaml", via: "./via.yaml" },
    exports: { cli: { show: { commands: { direct: "lib#cli/read", indirect: "via#cli/forward" } } } },
  });
  await put("diamond/lib.yaml", { plugins: { via: "./via.yaml" }, exports: { cli: { read: "via#cli/leaf" } } });
  await put("diamond/via.yaml", {
    plugins: { lib: "./lib.yaml" }, exports: { cli: { leaf: { call: "./leaf.mjs" }, forward: "lib#cli/read" } },
  });
  await assert.rejects(listProject(file, undefined, "show", "cli"), /项目循环依赖.*via\.yaml.*lib\.yaml.*via\.yaml/);
});

await test("同一组合经两条路径进入，静态声明和回调补绑各按实际祖先判环", async () => {
  const file = await put("routes/app.yaml", { plugins: { lib: "./lib.yaml", via: "./via.yaml" } });
  await put("routes/via.yaml", { plugins: { lib: "./lib.yaml", leaf: "./leaf.mjs" } });
  await put("routes/lib.yaml", {
    plugins: {
      via: "./via.yaml", send: { module: "./send.mjs", callbacks: { "/to": {} } },
      read: { module: "./read.mjs", slots: ["/x"] },
    },
    exports: { actions: { direct: "./direct.yaml", outer: "./outer.yaml", inner: "./inner.yaml" } },
  });
  await put("routes/leaf.mjs", "export default () => 42;");
  await put("routes/direct.yaml", "run: {$via.leaf: null}");
  await put("routes/outer.yaml", "run: {$inner: null}");
  await put("routes/inner.yaml", "run: {$send: {to: {$read: {}}}}");
  await put("routes/send.mjs", "export default ({to}, ctx) => ctx.call(to, {x: {'$via.leaf': null}});");
  await put("routes/read.mjs", "export default ({x}, ctx) => ctx.call(x);");
  const owner = await readProjectDefinition(file);
  const both = (name: string) => loadProjectRequest(owner, {
    tasks: ["lib", "via.lib"].map(id => ({ id, run: { ["$" + id + "." + name]: null } })),
  });
  const cycle = /项目循环依赖.*via\.yaml.*lib\.yaml.*via\.yaml/;
  await assert.rejects(both("direct"), cycle);
  const { registry } = await both("outer");
  assert.equal(await runAction("lib.outer", null, registry), 42);
  await assert.rejects(runAction("via.lib.outer", null, registry), cycle);
});

await test("按变体合并后的槽位加载动作，未使用的循环定义仍须拒绝", async () => {
  const file = await put("variants.yaml", { plugins: {
    wrap: { module: "./wrap.mjs", slots: ["/x"] }, extra: "./wrap.mjs",
  } });
  await put("wrap.mjs", "export default ({x}) => x");
  const owner = await readProjectDefinition(file);
  const raw = {
    run: { $wrap: { x: { $absent: 1 } } },
    variants: { plain: { x: "ok" }, nested: { x: { $extra: {} } } },
  };
  const { request, registry } = await loadProjectRequest(owner, raw);
  assert.deepEqual(request.tasks[0].input, { x: "ok" });
  assert(registry.has("extra"), "变体新增的槽位目标也须绑定");
  await assert.rejects(loadProjectRequest(owner, { ...raw, defs: { bad: { $ref: "#/defs/bad" } } }), /循环引用.*defs\/bad/);
});

await test("查询依赖别名只匹配默认动作，不读取同名命令的挂载", async () => {
  const file = await put("alias.yaml", { plugins: { kit: "./alias-kit.yaml" } });
  await put("alias-kit.yaml", {
    plugins: { absent: "./missing.yaml" }, defaultAction: "count",
    exports: { actions: { count: "./unloaded.mjs" }, cli: { count: "absent#cli/show" } },
  });
  assert.partialDeepStrictEqual(await queryEntries("plugin", { name: "kit" }, file), {
    kind: "action", name: "kit", declaration: { name: "count" },
  });
  await assert.rejects(queryEntries("plugin", { name: "kit.count" }, file), /missing\.yaml/);
});

await test("整组转导与显式同名、挂载环路不能被定向查找掩盖", async () => {
  const root = await put("conflict.yaml", {
    plugins: { kit: "./kit.yaml" }, exports: { cli: { $merge: ["kit#cli", { show: { call: "./show.mjs" } }] } },
  });
  await put("kit.yaml", { exports: { cli: { show: { call: "./show.mjs" } } } });
  await assert.rejects(invokeProject(["show", "--help"], root), /冲突.*show/);
  await put("kit.yaml", { plugins: { back: "./conflict.yaml" }, exports: { cli: { show: "back#cli/show" } } });
  await assert.rejects(invokeProject(["show", "--help"], root), /项目循环依赖/);
});

await test("合并首次加载，不缓存无键结果；稳定调用保留契约而不重读清单", async () => {
  const file = await put("app.yaml", { plugins: { book: "./book/jr.yaml", other: "./missing.yaml" } });
  const provider = await put("book/jr.yaml", { defaultAction: "ping", exports: { actions: {
    ping: { module: "./ping.mjs", schema: { type: "string" } }, unused: "./missing.mjs",
  } } });
  await put("book/ping.mjs", `import { appendFileSync } from "node:fs";
    const log = value => appendFileSync(new URL("events", import.meta.url), value);
    log("I"); export default value => { log("C"); return value.length; };`);
  const load = projectLoader(await readProjectDefinition(file));
  const [left, right] = await Promise.all([load("book", "a"), load("book", "a")]);
  assert.equal(left.get("book"), right.get("book"), "并发首调应复用绑定而不只复用 Node 模块");
  assert.deepEqual(await Promise.all([runAction("book", "a", left), runAction("book", "a", right)]), [1, 1]);
  await rename(provider, provider + ".offline");
  const call = async (value: string | number) => runAction("book", value, await load("book", value));
  assert.equal(await call("next"), 4);
  await assert.rejects(call(42), /schema/);
  assert.equal(await readFile(join(lab.path, "book/events"), "utf8"), "ICCC");
  const second = projectLoader(await readProjectDefinition(file));
  await assert.rejects(second("book", "a"), /找不到本地清单/);
});

await test("同一环境首次求值失败后可修复重试，组合用声明处的私有绑定", async () => {
  const file = await put("flow.yaml", {
    plugins: { inner: "./inner.mjs", unused: "./missing.yaml" },
    exports: { actions: { route: "./request.yaml" } },
  });
  await put("request.yaml", "run: {$inner: hello}");
  await put("inner.mjs", "throw new Error('not ready');");
  const load = projectLoader(await readProjectDefinition(file));
  const call = async () => runAction("route", null, await load("route", null));
  await assert.rejects(call(), /无法加载插件.*inner/);
  await put("inner.mjs", "export default text => text.toUpperCase()");
  assert.equal(await call(), "HELLO");
  const app = await put("private.yaml", { plugins: { lib: "./flow.yaml" } });
  assert(!(await projectLoader(await readProjectDefinition(app))("lib.inner", null)).has("lib.inner"));
});

await test("相对导入的依赖求值失败，修复后同一环境和新环境都能加载", async () => {
  const file = await put("retry/jr.yaml", { plugins: { read: "./entry.mjs" } });
  await put("retry/entry.mjs", 'import value from "./part.mjs"; export default () => value;');
  await put("retry/part.mjs", `import { appendFileSync } from "node:fs";
    appendFileSync(new URL("attempts", import.meta.url), "I");
    throw new Error("not ready"); export default 0;`);
  const load = projectLoader(await readProjectDefinition(file));
  await assert.rejects(load("read", null), /无法加载插件.*entry/);
  assert.equal(await readFile(join(lab.path, "retry/attempts"), "utf8"), "I", "首次求值失败不能自动重放初始化");
  const reopened = projectLoader(await readProjectDefinition(file));
  await assert.rejects(reopened("read", null), /无法加载插件.*entry/);
  await put("retry/part.mjs", "export default 42;");
  for (const open of [load, reopened, projectLoader(await readProjectDefinition(file))]) {
    assert.equal(await runAction("read", null, await open("read", null)), 42);
  }
});

await test("预览不执行回调；直接请求与 YAML 组合都在声明处补齐动态实参中的动作", async () => {
  const file = await put("provider/jr.yaml", {
    plugins: {
      report: { module: "./report.mjs", callbacks: { "/via": {} } },
      check: { module: "./check.mjs", slots: ["/value"] },
      count: "./count.mjs",
      unused: "./unavailable.yaml",
    },
    exports: { actions: { wrapped: "./report.yaml" } },
  });
  await put("provider/report.mjs", `import { appendFileSync } from "node:fs";
    export default ({via}, ctx) => {
      appendFileSync(new URL("calls", import.meta.url), "R");
      return ctx.call(via, {value: {$count: "hello"}});
    }`);
  await put("provider/check.mjs", "export default ({value}, ctx) => ctx.call(value);");
  await put("provider/count.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default text => text.length;`);
  await put("provider/report.yaml", { run: { $report: { via: { $check: {} } } } });
  const app = await put("consumer/jr.yaml", { plugins: { lib: "../provider/jr.yaml", count: "./wrong.mjs" } });
  await put("consumer/wrong.mjs", "export default () => 99;");
  const before = process.cwd();
  try {
    process.chdir(dirname(file));
    const args = { target: "report.yaml" };
    const plan = await preview(args);
    assert.equal(plan.exitCode, 0, plan.stderr);
    const tasks = JSON.parse(plan.stdout);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].action, "report");
    assert.deepEqual(tasks[0].input, { via: { $check: {} } });
    const calls = join(dirname(file), "calls");
    assert(!existsSync(calls), "预览不能执行根动作");
    assert(!existsSync(join(dirname(file), "loaded")));
    const direct = await run(args);
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.deepEqual(JSON.parse(direct.stdout), [{ id: "default", result: 5 }]);
    process.chdir(dirname(app));
    const wrapped = await run({ target: "lib.wrapped", input: "ignored" });
    assert.equal(wrapped.exitCode, 0, wrapped.stderr);
    assert.deepEqual(JSON.parse(wrapped.stdout), [{ id: "default", result: 5 }]);
    assert.equal(await readFile(calls, "utf8"), "RR");
  } finally {
    process.chdir(before);
  }
});

await test("契约按对象缓存，同一 $id 的内部 $ref 互不覆盖，也不跨契约补引用", () => {
  const $id = "https://fixture.invalid/schema";
  const contract = (type: string) => ({ $id, $defs: { field: { type } }, $ref: "#/$defs/field" });
  const text = contract("string");
  const first = validator(text, "text");
  const second = validator(contract("integer"), "amount");
  assert(first && second);
  assert(first("hello") && !first(5));
  assert(second(5) && !second("hello"));
  assert.equal(validator(text, "again"), first);
  assert.throws(() => validator({ $ref: $id }, "other"), /other.*Schema 编译失败/);
  assert.throws(() => validator(contract("bad-type"), "invalid"), /invalid.*Schema 编译失败/);
});
