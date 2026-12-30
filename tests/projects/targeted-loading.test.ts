import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { test } from "node:test";
import { preview, run } from "../../plugins/local/index.ts";
import { validator } from "../../plugins/schema/schema.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { invokeCommand } from "../../plugins/manager/dispatch.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { object } from "../../plugins/contracts/model.ts";
import { executeBatch } from "../../plugins/execution/index.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { prepareLocalRequest, createLoader } from "../../plugins/local/requests.ts";
import { selectAction } from "../../plugins/declarations/resolution.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { withRuntime } from "../../plugins/sources/release.ts";
import { helpExamples } from "../support/help.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("帮助、详情与执行只走选中的命令；完整枚举仍检查缺件", async t => {
  const { put, file: path } = await projectWorkspace(t);
  const root = await put("jr.yaml", {
    plugins: { gone: "./missing.yaml", lib: "./lib/jr.yaml" },
    exports: { cli: {
      lookup: "lib#cli/read", other: "gone#cli/run",
      tools: { inspect: { module: "lib#cli/read" } },
    } },
  });
  await put("lib/jr.yaml", {
    plugins: { absent: "./unused.yaml", read: "./read.mjs" },
    exports: { cli: { "read <id>": { call: "$read", help: "按编号读取", examples: [{ id: "A" }] }, skip: "absent#cli/show" } },
  });
  await put("lib/read.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default ({id}) => "lib:" + id;`);
  const help = await invokeCommand(["lookup", "--help"], root);
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /lookup <id>/);
  assert.deepEqual(helpExamples(help.stdout), [{ id: "A" }]);
  assert.partialDeepStrictEqual(await queryEntries({ name: "lookup" }, root), { help: "按编号读取" });
  assert(!existsSync(path("lib/loaded")));
  const result = await invokeCommand(["tools", "inspect", "module", "A"], root);
  assert.deepEqual(result, { exitCode: 0, stdout: "lib:A", stderr: "" });
  assert(existsSync(path("lib/loaded")));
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
  const show = () => queryEntries({ from: "good", kind: "action", name: "echo" }, app);
  const owner = await readAll(app);
  const prepare = () => prepareLocalRequest(owner, { run: { "$good.echo": "ok" } });
  assert.partialDeepStrictEqual(await withRuntime("0.1.0", show), { name: "good.echo", runtime: "0.9.7" });
  await assert.rejects(withRuntime("0.1.0", prepare), /good\.yaml runtime.*0\.9\.7.*0\.1\.0/);
  assert(!existsSync(file("loaded")));
  await withRuntime("0.9.7", async () => {
    assert.deepEqual(await executeBatch(await prepare()), [{ id: "default", result: "ok" }]);
    assert(existsSync(file("loaded")));
    await put("jr.lock", { plugins: { other: { ...other, runtime: "^0.1.0" } } });
    await assert.rejects(prepare(), /jr\.lock.*other\.yaml runtime/);
    await put("jr.lock", { plugins: { other: { ...other, platform: "invalid" } } });
    await assert.rejects(show(), /jr\.lock.*other\.yaml.*平台/);
  });
});

test("最终名称判重包含本地私有动作和带前缀的依赖命令", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("shadow.yaml", {
    plugins: { count: "./private.mjs", kit: "./commands.yaml" },
    exports: { actions: { count: "./public.mjs" }, cli: { "kit.read": { call: "./own.mjs" } } },
  });
  await put("commands.yaml", { exports: { cli: { read: { call: "./read.mjs" } } } });
  await assert.rejects(queryEntries({ name: "count", kind: "action" }, file), /名称冲突.*count/);
  await assert.rejects(invokeCommand(["kit.read", "--help"], file), /名称冲突.*kit\.read/);
});

test("重叠别名分别匹配剩余名称与默认动作，两个命中仍冲突", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("app.yaml", { plugins: { a: "./lib.yaml", "a.a": "./lib.yaml" } });
  const owner = await readAll(file);
  await put("run.mjs", "export default () => 42;");
  const lib = (actions: Record<string, string>) => put("lib.yaml", {
    defaultAction: "run", exports: { actions },
  });
  await lib({ run: "./run.mjs" });
  const select = () => prepareLocalRequest(owner, { run: { "$a.a": null } });
  assert.deepEqual(await executeBatch(await select()), [{ id: "default", result: 42 }]);
  await lib({ run: "./run.mjs", a: "./run.mjs" });
  await assert.rejects(select(), /名称冲突 a\.a/);
});

test("短别名沿用旧声明的未命中不能遮住长别名新读到的同名动作", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("app.yaml", { plugins: {
    a: "./other.yaml", "a.b": "./lib.yaml", "a.b.new": "./lib.yaml",
  } });
  await put("other.yaml", { exports: { actions: { "b.new": "./run.mjs" } } });
  await put("run.mjs", "export default () => 42;");
  await put("lib.yaml", { exports: { actions: { old: "./run.mjs" } } });
  const load = createLoader(await readAll(file));
  assert((await load("a.b.old", null)).has("a.b.old"));
  // a.b 在旧声明里找不到 new；a.b.new 首次选源时，默认动作 new 已与 a 的 b.new 冲突。
  await put("lib.yaml", { defaultAction: "new", exports: { actions: { old: "./run.mjs", new: "./run.mjs" } } });
  await assert.rejects(load("a.b.new", null), /名称冲突 a\.b\.new/);
});

test("已从直达路径查过的命令，换一条路径仍检查子树里的祖先", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("app.yaml", {
    plugins: { lib: "./lib.yaml", via: "./via.yaml" },
    exports: { cli: { show: { commands: { direct: "lib#cli/read", indirect: "via#cli/forward" } } } },
  });
  await put("lib.yaml", { plugins: { via: "./via.yaml" }, exports: { cli: { read: "via#cli/leaf" } } });
  await put("via.yaml", {
    plugins: { lib: "./lib.yaml" }, exports: { cli: { leaf: { call: "./leaf.mjs" }, forward: "lib#cli/read" } },
  });
  await assert.rejects(listEntries(file, undefined, "show", "cli"), /项目循环依赖.*via\.yaml.*lib\.yaml.*via\.yaml/);
});

test("未命中不沿私有别名判环，静态组合和回调补绑按实际祖先判环", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("app.yaml", { plugins: { lib: "./lib.yaml", via: "./via.yaml", "via.lib": "./lib.yaml" } });
  const via = await put("via.yaml", {
    plugins: { lib: "./lib.yaml" },
    exports: { actions: { leaf: "./leaf.mjs", direct: "./via-direct.yaml", outer: "./via-outer.yaml" } },
  });
  await put("via-direct.yaml", "run: {$lib.direct: null}");
  await put("via-outer.yaml", "run: {$lib.outer: null}");
  await put("lib.yaml", {
    plugins: {
      via: "./via.yaml", send: { module: "./relay.mjs#send", callbacks: { "/to": {} } },
      read: { module: "./relay.mjs#read", slots: ["/x"] },
    },
    exports: { actions: { direct: "./direct.yaml", outer: "./outer.yaml", inner: "./inner.yaml" } },
  });
  await put("leaf.mjs", "export default () => 42;");
  await put("direct.yaml", "run: {$via.leaf: null}");
  await put("outer.yaml", "run: {$inner: null}");
  await put("inner.yaml", "run: {$send: {to: {$read: {}}}}");
  await put("relay.mjs", `export const send = ({to}, ctx) => ctx.call(to, {x: {"$via.leaf": null}});
    export const read = ({x}, ctx) => ctx.call(x);`);
  const owner = await readAll(file);
  await assert.rejects(selectAction(owner, "via.lib.via.missing"), /未找到动作 via\.lib\.via\.missing/);
  const both = (name: string) => prepareLocalRequest(owner, {
    tasks: ["lib", "via"].map(id => ({ id, run: { ["$" + id + "." + name]: null } })),
  });
  const cycle = /项目循环依赖.*via\.yaml.*lib\.yaml.*via\.yaml/;
  const root = createLoader(await readAll(via));
  await assert.rejects(root("direct", null), cycle);
  await assert.rejects(both("direct"), cycle);
  const { registry } = await both("outer");
  assert.equal(await runAction("lib.outer", null, registry), 42);
  await assert.rejects(runAction("via.outer", null, registry), cycle);
});

test("变体只加载覆盖后的槽位目标，未使用的循环定义仍拒绝", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", { plugins: {
    wrap: { module: "./wrap.mjs", slots: ["/x"] },
    extra: { module: "./wrap.mjs#extra", readOnly: true }, base: { module: "./base.mjs", readOnly: true },
  } });
  await put("wrap.mjs", "export default ({x}, ctx) => ctx.get(x); export const extra = () => 42;");
  await put("base.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default x => x;`);
  const owner = await readAll(manifest);
  const run = { $wrap: { x: { $base: 1 } } };
  const variants = { plain: { x: "ok" }, nested: { x: { $extra: {} } } };
  const batch = await prepareLocalRequest(owner, { run, variants });
  assert(batch.registry.has("extra"));
  assert.deepEqual(await executeBatch(batch), [{ id: "plain", result: "ok" }, { id: "nested", result: 42 }]);
  assert(!existsSync(file("loaded")));
  const original = await prepareLocalRequest(owner, { run });
  assert.deepEqual(await executeBatch(original), [{ id: "default", result: 1 }]);
  assert(existsSync(file("loaded")));
  await assert.rejects(prepareLocalRequest(owner, { run, variants, defs: { bad: { $ref: "#/defs/bad" } } }),
    /循环引用.*defs\/bad/);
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
  const file = await put("reader.yaml", { plugins, defaultAction: "kit" });
  await assert.rejects(listEntries(file), /defaultAction.*kit.*公开动作/);
  await put("reader.yaml", { plugins, exports: {}, defaultCli: "kit.notes" });
  await assert.rejects(invokeCommand(["--help"], file), /defaultCli.*kit\.notes.*命令树/);
});

test("defaultCli 指向脚本时全量列表报错，仍可点查其他命令树", async t => {
  const { put } = await projectWorkspace(t);
  const cli = { notes: { commands: { count: "./count.mjs" } }, script: "./count.mjs" };
  const file = await put("jr.yaml", { defaultCli: "script", exports: { cli } });
  await assert.rejects(listEntries(file), /defaultCli.*script.*命令树/);
  const [notes] = await listEntries(file, undefined, "notes", "cli");
  assert(notes?.kind === "cli" && notes.name === "notes" && notes.tree);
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
    ping: { module: "./ping.mjs", schema: { type: "string" } }, unused: "./unused.mjs",
  } } });
  await put("book/ping.mjs", `import { appendFileSync } from "node:fs";
    const log = value => appendFileSync(new URL("events", import.meta.url), value);
    log("I"); export default value => { log("C"); return value.length; };`);
  await put("book/unused.mjs", `import { appendFileSync } from "node:fs";
    appendFileSync(new URL("events", import.meta.url), "U");
    export default () => null;`);
  const events = () => readFile(path("book/events"), "utf8");
  const load = createLoader(await readAll(file));
  const [left, right] = await Promise.all([load("book", "a"), load("book", "a")]);
  assert.equal(left.get("book"), right.get("book"), "并发首调应复用绑定而不只复用 Node 模块");
  assert.deepEqual(await Promise.all([runAction("book", "a", left), runAction("book", "a", right)]), [1, 1]);
  assert.equal(await events(), "ICC");
  await load("book.unused", null);
  assert.equal(await events(), "ICCU");
  await rename(provider, provider + ".offline");
  const call = async (value: string | number) => runAction("book", value, await load("book", value));
  assert.equal(await call("next"), 4);
  await assert.rejects(call(42), /schema/);
  assert.equal(await events(), "ICCUC");
  const second = createLoader(await readAll(file));
  await assert.rejects(second("book", "a"), /找不到本地清单/);
});

test("组合私有模块的相对依赖求值失败不会自动重放，修复后原环境和新环境都能加载", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", {
    plugins: { inner: "./inner.mjs" }, exports: { actions: { route: "./request.yaml" } },
  });
  await put("request.yaml", "run: {$inner: hello}");
  await put("inner.mjs", 'import convert from "./part.mjs"; export default text => convert(text);');
  await put("part.mjs", `import { appendFileSync } from "node:fs";
    appendFileSync(new URL("attempts", import.meta.url), "I");
    throw new Error("not ready"); export default null;`);
  const load = createLoader(await readAll(manifest));
  await assert.rejects(load("route", null), /无法加载插件.*inner/);
  assert.equal(await readFile(file("attempts"), "utf8"), "I");
  await put("part.mjs", "export default text => text.toUpperCase();");
  for (const open of [load, createLoader(await readAll(manifest))]) {
    assert.equal(await runAction("route", null, await open("route", null)), "HELLO");
  }
});

test("预览不执行回调；直接请求与 YAML 组合都在声明处补齐动态实参中的动作", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("provider/jr.yaml", {
    plugins: {
      report: { module: "./report.mjs", callbacks: { "/via": {} } },
      check: { module: "./report.mjs#check", slots: ["/value"] },
      count: "./count.mjs",
    },
    exports: { actions: { wrapped: "./report.yaml" } },
  });
  await put("provider/report.mjs", `import { appendFileSync } from "node:fs";
    export default ({via}, ctx) => {
      appendFileSync(new URL("calls", import.meta.url), "R");
      return ctx.call(via, {value: {$count: "hello"}});
    };
    export const check = ({value}, ctx) => ctx.call(value);`);
  await put("provider/count.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default text => text.length;`);
  const target = await put("provider/report.yaml", { run: { $report: { via: { $check: {} } } } });
  await put("consumer/jr.yaml", { plugins: { lib: "../provider/jr.yaml", count: "./wrong.mjs" } });
  await put("consumer/wrong.mjs", "export default () => 99;");
  const args = { in: file("provider"), target };
  const plan = await preview(args);
  assert.equal(plan.exitCode, 0, plan.stderr);
  const tasks: unknown = JSON.parse(plan.stdout);
  assert(Array.isArray(tasks) && tasks.length === 1 && object(tasks[0]));
  assert.equal(tasks[0].action, "report");
  assert.deepEqual(tasks[0].input, { via: { $check: {} } });
  assert(!existsSync(file("provider/calls")));
  assert(!existsSync(file("provider/loaded")));
  const direct = await run(args);
  assert.equal(direct.exitCode, 0, direct.stderr);
  assert.deepEqual(JSON.parse(direct.stdout), [{ id: "default", result: 5 }]);
  assert(existsSync(file("provider/loaded")));
  const wrapped = await run({ in: file("consumer"), target: "lib.wrapped", input: "ignored" });
  assert.equal(wrapped.exitCode, 0, wrapped.stderr);
  assert.deepEqual(JSON.parse(wrapped.stdout), [{ id: "default", result: 5 }]);
  assert.equal(await readFile(file("provider/calls"), "utf8"), "RR");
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
});
