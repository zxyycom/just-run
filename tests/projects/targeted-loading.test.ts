import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { preview, run } from "../../plugins/local/index.ts";
import { validator } from "../../plugins/schema/schema.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { invokeCommand } from "../../plugins/manager/dispatch.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { object } from "../../plugins/contracts/model.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { loadActions, prepareLocalRequest, createLoader } from "../../plugins/local/requests.ts";
import { selectAction } from "../../plugins/declarations/resolution.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { openActions } from "../../plugins/runtime/actions.ts";
import { withRuntime } from "../../plugins/sources/release.ts";
import { helpExamples } from "../support/help.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("帮助、详情与执行只走选中的命令；完整枚举仍检查缺件", async t => {
  const { put, file: path } = await projectWorkspace(t);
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
  async function invoke(...args: string[]) {
    const result = await invokeCommand(args, root);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  }
  assert.equal(await invoke("notes", "count", "hello"), "5\n");
  const help = await invoke("lookup", "--help");
  assert.match(help, /lookup <id>/);
  assert.deepEqual(helpExamples(help), [{ id: "A" }]);
  assert.partialDeepStrictEqual(await queryEntries({ name: "lookup" }, root),
    { help: "按编号读取", examples: [{ id: "A" }] });
  assert.match(await invoke("tools", "inspect", "module", "--help"), /inspect module <id>/);
  assert(!existsSync(path("lib/loaded")));
  assert.equal(await invoke("lookup", "A"), "lib:A");
  assert(existsSync(path("lib/loaded")), "实际执行应命中同一份导入探针");
  assert.equal(await invoke("part", "get", "B"), "lib:B");
  assert.equal(await invoke("tools", "inspect", "module", "C"), "lib:C");
  await assert.rejects(invokeCommand(["unknown"], root), /找不到公开命令.*unknown/);
  await assert.rejects(listEntries(root), /missing\.yaml/);
});

test("点名动作不受未选发行项的 JR 要求影响，仍拒绝损坏的锁", async t => {
  const { put, file } = await projectWorkspace(t);
  const app = await put("jr.yaml", { plugins: { good: "./good.yaml", other: "./other.yaml" } });
  await put("good.yaml", { runtime: "0.9.7", exports: { actions: { echo: "./echo.mjs" } } });
  await put("echo.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default value => value;`);
  const other = {
    source: "./other.yaml", name: "other", version: "1.0.0", runtime: "0.1.0", platform: "default", plugins: {},
    exports: { actions: { read: "read.mjs" } }, artifacts: { "read.mjs": { url: "./read.mjs", sha256: "a".repeat(64) } },
  };
  await put("jr.lock", { plugins: { other } });
  const target = "good.echo";
  const show = () => queryEntries({ from: "good", kind: "action", name: "echo" }, app);
  assert.partialDeepStrictEqual(await withRuntime("0.1.0", show), { name: target, runtime: "0.9.7" });
  await assert.rejects(withRuntime("0.1.0", () => loadActions(app, { target })), /good\.yaml runtime.*0\.9\.7.*0\.1\.0/);
  assert(!existsSync(file("loaded")));
  await withRuntime("0.9.7", async () => {
    assert.equal(await runAction(target, "ok", (await loadActions(app, { target })).registry), "ok");
    assert(existsSync(file("loaded")));
    await put("jr.lock", { plugins: { other: { ...other, runtime: "^0.1.0" } } });
    await assert.rejects(loadActions(app, { target }), /jr\.lock.*other\.yaml runtime/);
    await put("jr.lock", { plugins: { other: { ...other, platform: "invalid" } } });
    await assert.rejects(show(), /jr\.lock.*other\.yaml.*平台/);
  });
});

test("换宿主后同一动作环境不能沿用已通过的使用方或提供方检查", async t => {
  const { put, cleanup } = await projectWorkspace(t);
  const runtime = "0.9.7";
  await put("echo.mjs", "export default value => value;");
  const exports = { actions: { echo: "./echo.mjs" } };
  await put("provider.yaml", { runtime, exports });
  for (const [file, target, definition, reason] of [
    ["app.yaml", "echo", { runtime, exports }, /app\.yaml runtime/],
    ["consumer.yaml", "lib.echo", { plugins: { lib: "./provider.yaml" } }, /provider\.yaml runtime/],
  ] as const) {
    const manifest = await put(file, definition);
    const actions = await withRuntime(runtime, () => openActions(manifest));
    cleanup.defer(() => actions.close());
    const call = () => actions.call(target, "ok");
    assert.equal(await withRuntime(runtime, call), "ok");
    await assert.rejects(withRuntime("0.1.0", call), { stage: "load", message: reason });
  }
});

test("最终名称判重包含本地私有动作和带前缀的依赖命令", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("shadow.yaml", {
    plugins: { count: "./private.mjs", kit: "./commands.yaml", unused: "./missing.yaml" },
    exports: { actions: { count: "./public.mjs" }, cli: { "kit.read": { call: "./own.mjs" } } },
  });
  await put("commands.yaml", { exports: { cli: { read: { call: "./read.mjs" } } } });
  await assert.rejects(queryEntries({ name: "count", kind: "action" }, file), /名称冲突.*count/);
  await assert.rejects(invokeCommand(["kit.read", "--help"], file), /名称冲突.*kit\.read/);
});

test("重叠别名分别匹配剩余名称与默认动作，两个命中仍冲突", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("overlap/app.yaml", { plugins: { a: "./lib.yaml", "a.a": "./lib.yaml" } });
  const owner = await readAll(file);
  await put("overlap/run.mjs", "export default () => 42;");
  const lib = (actions: Record<string, string>) => put("overlap/lib.yaml", {
    defaultAction: "run", exports: { actions },
  });
  await lib({ run: "./run.mjs" });
  const target = "a.a";
  assert.equal((await selectAction(owner, target)).name, "run");
  assert.equal(await runAction(target, null, (await loadActions(owner, { target })).registry), 42);
  await lib({ run: "./run.mjs", a: "./run.mjs" });
  await assert.rejects(selectAction(owner, target), /名称冲突 a\.a/);
  await assert.rejects(loadActions(owner, { target }), /名称冲突 a\.a/);
});

test("短别名沿用旧声明的未命中不能遮住长别名新读到的同名动作", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("revision/app.yaml", { plugins: {
    a: "./other.yaml", "a.b": "./lib.yaml", "a.b.new": "./lib.yaml",
  } });
  await put("revision/other.yaml", { exports: { actions: { "b.new": "./run.mjs" } } });
  await put("revision/run.mjs", "export default () => 42;");
  await put("revision/lib.yaml", { exports: { actions: { old: "./run.mjs" } } });
  const load = createLoader(await readAll(file));
  assert((await load("a.b.old", null)).has("a.b.old"));
  // a.b 在旧声明里找不到 new；a.b.new 首次选源时，默认动作 new 已与 a 的 b.new 冲突。
  await put("revision/lib.yaml", { defaultAction: "new", exports: { actions: { old: "./run.mjs", new: "./run.mjs" } } });
  await assert.rejects(load("a.b.new", null), /名称冲突 a\.b\.new/);
});

test("点名未公开的多层路径不沿私有别名判环，选中实际经过该环的组合才拒绝", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("miss/app.yaml", { plugins: { a: "./lib.yaml", "a.v": "./via.yaml" } });
  await put("miss/lib.yaml", { plugins: { "v.l": "./leaf.yaml" } });
  await put("miss/via.yaml", { plugins: { l: "./leaf.yaml" }, exports: { actions: { check: "./check.yaml" } } });
  await put("miss/check.yaml", "run: {$l.visit: null}");
  await put("miss/leaf.yaml", { plugins: { back: "./via.yaml" }, exports: { actions: { visit: "./visit.yaml" } } });
  await put("miss/visit.yaml", "run: {$back.check: null}");
  const target = "a.v.l.back.missing";
  await assert.rejects(selectAction(await readAll(file), target), /未找到动作 a\.v\.l\.back\.missing/);
  assert(!(await loadActions(file, { target })).registry.has(target));
  const cycle = /项目循环依赖.*via\.yaml.*leaf\.yaml.*via\.yaml/;
  await assert.rejects(loadActions(file, { target: "a.v.check" }), cycle);
});

test("跨项目组合不能通过另一份请求绕过祖先项目检查", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("parent.yaml", {
    plugins: { child: "./child.yaml" }, exports: { actions: { route: "./outer.yaml", leaf: "./leaf.mjs" } },
  });
  await put("child.yaml", { plugins: { back: "./parent.yaml" }, exports: { actions: { wrap: "./inner.yaml" } } });
  await put("outer.yaml", "run: {$child.wrap: null}");
  await put("inner.yaml", "run: {$back.leaf: null}");
  await put("leaf.mjs", "export default () => 42");
  const load = createLoader(await readAll(file));
  await assert.rejects(load("route", null), /项目循环依赖.*parent\.yaml.*child\.yaml.*parent\.yaml/);
});

test("已从直达路径查过的命令，换一条路径仍检查子树里的祖先", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("diamond/app.yaml", {
    plugins: { lib: "./lib.yaml", via: "./via.yaml" },
    exports: { cli: { show: { commands: { direct: "lib#cli/read", indirect: "via#cli/forward" } } } },
  });
  await put("diamond/lib.yaml", { plugins: { via: "./via.yaml" }, exports: { cli: { read: "via#cli/leaf" } } });
  await put("diamond/via.yaml", {
    plugins: { lib: "./lib.yaml" }, exports: { cli: { leaf: { call: "./leaf.mjs" }, forward: "lib#cli/read" } },
  });
  await assert.rejects(listEntries(file, undefined, "show", "cli"), /项目循环依赖.*via\.yaml.*lib\.yaml.*via\.yaml/);
});

test("同一组合经两条路径进入，静态声明和回调补绑各按实际祖先判环", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("routes/app.yaml", { plugins: { lib: "./lib.yaml", via: "./via.yaml" } });
  await put("routes/via.yaml", {
    plugins: { lib: "./lib.yaml" },
    exports: { actions: { leaf: "./leaf.mjs", direct: "./via-direct.yaml", outer: "./via-outer.yaml" } },
  });
  await put("routes/via-direct.yaml", "run: {$lib.direct: null}");
  await put("routes/via-outer.yaml", "run: {$lib.outer: null}");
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
  const owner = await readAll(file);
  const both = (name: string) => prepareLocalRequest(owner, {
    tasks: ["lib", "via"].map(id => ({ id, run: { ["$" + id + "." + name]: null } })),
  });
  const cycle = /项目循环依赖.*via\.yaml.*lib\.yaml.*via\.yaml/;
  await assert.rejects(both("direct"), cycle);
  const { registry } = await both("outer");
  assert.equal(await runAction("lib.outer", null, registry), 42);
  await assert.rejects(runAction("via.outer", null, registry), cycle);
});

test("按变体合并后的槽位加载动作，未使用的循环定义仍须拒绝", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("variants.yaml", { plugins: {
    wrap: { module: "./wrap.mjs", slots: ["/x"] }, extra: "./wrap.mjs",
  } });
  await put("wrap.mjs", "export default ({x}) => x");
  const owner = await readAll(file);
  const raw = {
    run: { $wrap: { x: { $absent: 1 } } },
    variants: { plain: { x: "ok" }, nested: { x: { $extra: {} } } },
  };
  const { request, registry } = await prepareLocalRequest(owner, raw);
  assert.deepEqual(request.tasks.find(item => item.id === "plain")?.input, { x: "ok" });
  assert(registry.has("extra"), "变体新增的槽位目标也须绑定");
  await assert.rejects(prepareLocalRequest(owner, { ...raw, defs: { bad: { $ref: "#/defs/bad" } } }), /循环引用.*defs\/bad/);
});

test("本地默认动作与提供方按种类点查不读取同名命令的挂载", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("alias.yaml", { plugins: { kit: "./alias-kit.yaml" } });
  await put("alias-kit.yaml", {
    plugins: { absent: "./missing.yaml" }, defaultAction: "count",
    exports: { actions: { count: "./unloaded.mjs" }, cli: { count: "absent#cli/show" } },
  });
  assert.equal((await selectAction(await readAll(file), "kit")).name, "count");
  await assert.rejects(queryEntries({ name: "kit" }, file), /找不到公开入口.*kit/);
  const query = { from: "kit", name: "count" };
  assert.partialDeepStrictEqual(await queryEntries({ ...query, kind: "action" }, file), {
    kind: "action", name: "kit.count", declaration: { name: "count" },
  });
  await assert.rejects(queryEntries(query, file), /missing\.yaml/);
});

test("直接依赖的公开命令和默认动作不能充当使用方未公开的默认入口", async t => {
  const { put } = await projectWorkspace(t);
  await put("kit.yaml", {
    defaultAction: "count", exports: { actions: { count: "./count.mjs" }, cli: { notes: { call: "$count" } } },
  });
  const plugins = { kit: "./kit.yaml" };
  for (const exports of [undefined, {}]) {
    const file = await put("reader.yaml", { plugins, exports, defaultAction: "kit" });
    await assert.rejects(listEntries(file), /defaultAction.*kit.*公开动作/);
    await put("reader.yaml", { plugins, exports, defaultCli: "kit.notes" });
    await assert.rejects(invokeCommand(["--help"], file), /defaultCli.*命令树/);
  }
});

test("defaultCli 指向不存在的命令或脚本时全量列表报错，点查其他命令树仍成功", async t => {
  const { put } = await projectWorkspace(t);
  await put("count.mjs", "export default () => 5;");
  const cli = { notes: { commands: { count: "./count.mjs" } }, script: "./count.mjs" };
  for (const defaultCli of ["missing", "script"]) {
    const file = await put("jr.yaml", { defaultCli, exports: { cli } });
    await assert.rejects(listEntries(file), new RegExp("defaultCli.*" + defaultCli + ".*命令树"));
    const [notes] = await listEntries(file, undefined, "notes", "cli");
    assert(notes?.kind === "cli" && notes.name === "notes" && notes.tree);
  }
});

test("整组转导与显式同名、挂载环路不能被定向查找掩盖", async t => {
  const { put } = await projectWorkspace(t);
  const root = await put("conflict.yaml", {
    plugins: { kit: "./kit.yaml" }, exports: { cli: { $merge: ["kit#cli", { show: { call: "./show.mjs" } }] } },
  });
  await put("kit.yaml", { exports: { cli: { show: { call: "./show.mjs" } } } });
  await assert.rejects(invokeCommand(["show", "--help"], root), /冲突.*show/);
  await put("kit.yaml", { plugins: { back: "./conflict.yaml" }, exports: { cli: { show: "back#cli/show" } } });
  await assert.rejects(invokeCommand(["show", "--help"], root), /项目循环依赖/);
});

test("合并首次加载，不缓存无键结果；稳定调用保留契约而不重读清单", async t => {
  const { put, file: path } = await projectWorkspace(t);
  const file = await put("app.yaml", { plugins: { book: "./book/jr.yaml", other: "./missing.yaml" } });
  const provider = await put("book/jr.yaml", { defaultAction: "ping", exports: { actions: {
    ping: { module: "./ping.mjs", schema: { type: "string" } }, unused: "./missing.mjs",
  } } });
  await put("book/ping.mjs", `import { appendFileSync } from "node:fs";
    const log = value => appendFileSync(new URL("events", import.meta.url), value);
    log("I"); export default value => { log("C"); return value.length; };`);
  const load = createLoader(await readAll(file));
  const [left, right] = await Promise.all([load("book", "a"), load("book", "a")]);
  assert.equal(left.get("book"), right.get("book"), "并发首调应复用绑定而不只复用 Node 模块");
  assert.deepEqual(await Promise.all([runAction("book", "a", left), runAction("book", "a", right)]), [1, 1]);
  await rename(provider, provider + ".offline");
  const call = async (value: string | number) => runAction("book", value, await load("book", value));
  assert.equal(await call("next"), 4);
  await assert.rejects(call(42), /schema/);
  assert.equal(await readFile(path("book/events"), "utf8"), "ICCC");
  const second = createLoader(await readAll(file));
  await assert.rejects(second("book", "a"), /找不到本地清单/);
});

test("同一环境首次求值失败后可修复重试，组合用声明处的私有绑定", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("flow.yaml", {
    plugins: { inner: "./inner.mjs", unused: "./missing.yaml" },
    exports: { actions: { route: "./request.yaml" } },
  });
  await put("request.yaml", "run: {$inner: hello}");
  await put("inner.mjs", "throw new Error('not ready');");
  const load = createLoader(await readAll(file));
  const call = async () => runAction("route", null, await load("route", null));
  await assert.rejects(call(), /无法加载插件.*inner/);
  await put("inner.mjs", "export default text => text.toUpperCase()");
  assert.equal(await call(), "HELLO");
  const app = await put("private.yaml", { plugins: { lib: "./flow.yaml" } });
  assert(!(await createLoader(await readAll(app))("lib.inner", null)).has("lib.inner"));
});

test("相对导入的依赖求值失败，修复后同一环境和新环境都能加载", async t => {
  const { put, file: path } = await projectWorkspace(t);
  const file = await put("retry/jr.yaml", { plugins: { read: "./entry.mjs" } });
  await put("retry/entry.mjs", 'import value from "./part.mjs"; export default () => value;');
  await put("retry/part.mjs", `import { appendFileSync } from "node:fs";
    appendFileSync(new URL("attempts", import.meta.url), "I");
    throw new Error("not ready"); export default 0;`);
  const load = createLoader(await readAll(file));
  await assert.rejects(load("read", null), /无法加载插件.*entry/);
  assert.equal(await readFile(path("retry/attempts"), "utf8"), "I", "首次求值失败不能自动重放初始化");
  const reopened = createLoader(await readAll(file));
  await assert.rejects(reopened("read", null), /无法加载插件.*entry/);
  await put("retry/part.mjs", "export default 42;");
  for (const open of [load, reopened, createLoader(await readAll(file))]) {
    assert.equal(await runAction("read", null, await open("read", null)), 42);
  }
});

test("预览不执行回调；直接请求与 YAML 组合都在声明处补齐动态实参中的动作", async t => {
  const { put } = await projectWorkspace(t);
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
    const tasks: unknown = JSON.parse(plan.stdout);
    assert(Array.isArray(tasks) && tasks.length === 1 && object(tasks[0]));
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

test("同一 $id 的内部 $ref 互不覆盖，也不跨契约补引用", () => {
  const $id = "https://fixture.invalid/schema";
  const contract = (type: string) => ({ $id, $defs: { field: { type } }, $ref: "#/$defs/field" });
  const text = contract("string");
  const first = validator(text, "text");
  const second = validator(contract("integer"), "amount");
  assert(first && second);
  assert(first("hello") && !first(5));
  assert(second(5) && !second("hello"));
  assert.throws(() => validator({ $ref: $id }, "other"), /other.*Schema 编译失败/);
  assert.throws(() => validator(contract("bad-type"), "invalid"), /invalid.*Schema 编译失败/);
});
