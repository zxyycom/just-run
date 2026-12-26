import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { registerHooks } from "node:module";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { projectWorkspace } from "../support/workspace.ts";

async function consumer(t: TestContext, packages: string[]) {
  const { file, home, path, put } = await projectWorkspace(t);
  await put("package.json", { private: true, type: "module" });
  await mkdir(file("node_modules/@just-run"), { recursive: true });
  const plugins = join(import.meta.dirname, "../../plugins");
  const provided = new Set(packages.map(name => "@just-run/" + name));
  // 仅复用明确选用的第三方依赖。JR 链接全部留在副本内，不提供 vendor。
  for (const [owner, id] of [["schema", "ajv"], ["dsl", "yaml"], ["sources", "semver"]]) {
    if (!packages.includes(owner)) continue;
    provided.add(id);
    await symlink(await realpath(join(plugins, owner, "node_modules", id)), file("node_modules/" + id), "junction");
  }
  for (const name of packages) {
    const target = file("plugins/" + name);
    await cp(join(plugins, name), target, {
      recursive: true,
      filter: item => !["node_modules", "benchmarks", "consumer", "examples"].includes(basename(item)),
    });
    const manifest = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    // Runtime 的本地入口显式省略其他执行环境；其余包按默认安装检查可选依赖。
    const optional = name === "runtime" ? {} : manifest.optionalDependencies;
    for (const id of Object.keys({ ...manifest.dependencies, ...optional })) {
      assert(provided.has(id), name + " 多出运行依赖 " + id);
    }
    for (const id of Object.keys(manifest.peerDependencies ?? {})) {
      assert(provided.has(id) || manifest.peerDependenciesMeta?.[id]?.optional, name + " 要求安装 " + id);
    }
    await symlink(target, file("node_modules/@just-run/" + name), "junction");
  }
  return (code: string) => execFileSync(process.execPath, ["--no-global-search-paths", "--input-type=module", "-e",
    'import assert from "node:assert/strict";\n' + code], {
    cwd: path, env: { HOME: home, USERPROFILE: home, JR_HOME: file("jr"), SystemRoot: process.env.SystemRoot },
    stdio: "pipe", timeout: 15_000, windowsHide: true,
  });
}

test("库外只恢复 DSL 与来源解析，不安装 Schema、Ajv 或执行器", async t => {
  const run = await consumer(t, ["contracts", "dsl", "paths", "sources"]);
  run(`
    import { writeFile } from "node:fs/promises";
    import { readLock } from "@just-run/sources/cache";
    import { expandUnscheduled } from "@just-run/dsl/tasks";
    import { parseRequest } from "@just-run/dsl/document";
    const { tasks } = expandUnscheduled(parseRequest("run: {$count: {text: Hi}}", "yaml"), new Map());
    assert.equal(tasks[0].action, "count");
    assert.deepEqual(tasks[0].input, { text: "Hi" });
    await writeFile("jr.lock", '{"plugins":{}}');
    assert.deepEqual(Object.keys(await readLock("jr.lock")), []);
    await writeFile("jr.lock", '{"plugins":[]}');
    await assert.rejects(readLock("jr.lock"), /plugins.*需要对象/);
  `);
});

test("只给普通执行提供绑定和 Schema；同表未选的资源动作不强制装入调度器", async t => {
  const run = await consumer(t, ["contracts", "schema", "execution", "runtime"]);
  run(`
    import { executeAction, executeBatch } from "@just-run/execution";
    import { readSchedule } from "@just-run/execution/policy";
    import { createRuntime, createResources, createEvents } from "@just-run/runtime";
    import { createRuntime as local } from "@just-run/runtime/local";

    const count = { schema: { type: "string", minLength: 1 }, default: s => s.length };
    const registry = new Map([
      ["count", { version: "1", schema: count.schema, plugin: count }],
      ["gpu", { version: "1", uses: { gpu: 1 }, plugin: { default: () => assert.fail() } }],
    ]);
    assert.equal(await executeAction({ registry }, "count", "abc"), 3);
    const load = async (name, input) => {
      assert.deepEqual([name, input], ["count", "hello"]);
      return registry;
    };
    assert.equal(await executeAction({ load }, "count", "hello"), 5);
    const tasks = [{ id: "a", action: "count", input: "hi", sources: {} }];
    assert.deepEqual(await executeBatch({ registry, request: { tasks } }), [{ id: "a", result: 2 }]);
    const schedule = { relations: { a: {} } };
    assert.deepEqual(readSchedule({ limits: { gpu: 1 } }), { limits: { gpu: 1 } });
    await assert.rejects(executeBatch({ registry, request: { tasks, schedule } }), /本地 run 不支持/);
    for (const open of [local, createRuntime]) {
      const jr = open({ plugins: { count } });
      try {
        assert.equal(await jr.call("count", "hello"), 5);
        await assert.rejects(jr.call("count", ""), /schema/);
      } finally { await jr.close(); }
      await assert.rejects(jr.call("count", "x"), /已关闭/);
    }
    // 显式请求缺失能力不能绕过配额或将事件静默丢弃。
    registry.set("read", { version: "1", slots: ["/from"], plugin: { default: () => assert.fail() } });
    const nested = [{ id: "b", action: "read", input: { from: { $gpu: 1 } }, sources: {} }];
    await assert.rejects(executeBatch({ registry, request: { tasks: nested } }, true), /scheduler-core/);
    assert.throws(() => createResources({ gpu: 1 }), /scheduler-core/);
    assert.throws(() => createEvents(assert.fail), /@just-run\\/events/);
  `);
});

test("内存数据读写和传值交接不需要事件包；订阅变化时才需要", async t => {
  const run = await consumer(t, ["contracts", "schema", "execution", "runtime"]);
  run(`
    import { createRuntime } from "@just-run/runtime/local";
    import { createMemoryData } from "@just-run/runtime/data";
    import { createHandoff } from "@just-run/runtime/handoff";
    const store = createMemoryData();
    const writer = createRuntime({ plugins: store.bind(["create"]).plugins });
    const reader = store.bind(["read"]);
    const channel = createHandoff({ ...reader, scope: "app", offer: ["value"] }, { scope: "app", accept: ["value"] });
    try {
      await writer.call("create", { value: { count: 5 } });
      assert.equal(await channel.use(data => data.get("count")), 5);
      assert.throws(() => reader.subscribe(assert.fail), /@just-run\\/events/);
    } finally {
      await channel.close();
      await writer.close();
      store.close();
    }
  `);
});

test("普通事件独立投递，不重放旧序号", async t => {
  const run = await consumer(t, ["events"]);
  run(`
    import { createEventStream } from "@just-run/events";
    const stream = createEventStream();
    const seen = [];
    const stop = stream.listen("observe", "stock", "item", (version, value) => seen.push([version, value]));
    await stream.observe("stock", "item", 1, 5);
    await stream.observe("stock", "item", 1, 10);
    stop();
    await stream.observe("stock", "item", 2, 7);
    assert.deepEqual(seen, [[1, 5]]);
    stream.close();
  `);
});

test("只计算下轮时刻不需要触发器", async t => {
  const run = await consumer(t, ["time"]);
  run(`
    import { after } from "@just-run/time";
    assert.deepEqual(after({ at: 11, delay: 5 }), { nextAt: 16 });
  `);
});

test("本地触发不接入调度队列或服务；迟到的静默窗口和错过的周期按原时刻通知", async t => {
  const hooks = registerHooks({ load(url, context, next) {
    if (/\/(service|scheduling)\/|scheduler-core\/src\/state\.ts$/.test(url)) {
      throw new Error("本地触发不应加载 " + url);
    }
    return next(url, context);
  } });
  t.after(() => hooks.deregister());
  const { createEvents, scheduleTime } = await import("../../plugins/runtime/runtime.ts");
  let now = 0;
  const timers = new Map<() => void, number>();
  const clock = {
    now: () => now,
    schedule(at: number, wake: () => void) { timers.set(wake, at); return () => timers.delete(wake); },
  };
  const seen: number[] = [];
  const fail = (error: unknown) => { throw error; };
  const events = createEvents(fail, clock);
  t.after(() => events.close());
  events.subscribe("update", { source: "feed", object: "x", debounce: 5 }, e => { seen.push(e.at); });
  await events.emit("feed", "x", 1);
  now = 7;
  await events.emit("feed", "x", 2);
  assert.deepEqual(seen, [5]);
  const stop = scheduleTime({ at: 10, every: 10 }, async e => { seen.push(e.at); }, fail, clock);
  t.after(stop);
  now = 39;
  for (const wake of [...timers.keys()]) { timers.delete(wake); wake(); }
  await setImmediate();
  assert.deepEqual(seen.toSorted((a, b) => a - b), [5, 12, 30]);
  assert.deepEqual([...timers.values()], [40]);
  stop();
  assert.equal(timers.size, 0);
});

test("受调度动作首次执行时可同步创建独立资源池", async () => {
  const { executeAction } = await import("../../plugins/execution/index.ts");
  const { createResources } = await import("../../plugins/runtime/runtime.ts");
  const limits = { gpu: 1 };
  const registry = new Map([["work", { version: "1", uses: limits, plugin: { default: () => 5 } }]]);
  const pending = executeAction({ registry, limits }, "work", null);
  const pool = createResources(limits);
  assert.equal(await pending, 5);
  assert.deepEqual(pool.available(), limits);
});
