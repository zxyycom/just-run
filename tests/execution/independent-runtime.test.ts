import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { object } from "@just-run/contracts/values";
import { projectWorkspace } from "../support/workspace.ts";

async function consumer(t: TestContext, packages: string[]) {
  const { file, home, path } = await projectWorkspace(t);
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
      filter: item => !["node_modules", "benchmarks", "consumer", "examples", "docs"].includes(basename(item)),
    });
    const manifest: unknown = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
    assert(object(manifest));
    // Runtime 的本地入口显式省略其他执行环境；其余包按默认安装检查可选依赖。
    const optional = name === "runtime" ? {} : manifest.optionalDependencies ?? {};
    for (const deps of [manifest.dependencies ?? {}, optional]) {
      assert(object(deps));
      for (const id of Object.keys(deps)) assert(provided.has(id), name + " 多出运行依赖 " + id);
    }
    const meta = manifest.peerDependenciesMeta;
    for (const id of Object.keys(manifest.peerDependencies ?? {})) {
      assert(provided.has(id) || (object(meta) && object(meta[id]) && meta[id].optional === true), name + " 要求安装 " + id);
    }
    await symlink(target, file("node_modules/@just-run/" + name), "junction");
  }
  return (code: string) => execFileSync(process.execPath, ["--no-global-search-paths", "--input-type=module", "-e",
    'import assert from "node:assert/strict";\n' + code], {
    cwd: path, env: {
      HOME: home, USERPROFILE: home, JR_HOME: file("jr"), TMPDIR: path, TEMP: path, TMP: path,
      SystemRoot: process.env.SystemRoot,
    },
    stdio: "pipe", timeout: 15_000, windowsHide: true,
  });
}

test("库外展开请求和读锁，不安装 Schema、Ajv 或执行器", async t => {
  const run = await consumer(t, ["contracts", "dsl", "paths", "sources"]);
  run(`
    import { writeFile } from "node:fs/promises";
    import { readLock } from "@just-run/sources/cache";
    import { expandUnscheduled } from "@just-run/dsl/tasks";
    import { parseRequest } from "@just-run/dsl/document";
    const { tasks } = expandUnscheduled(parseRequest("run: {$count: {text: Hi}}", "yaml"), new Map());
    assert.equal(tasks[0].action, "count");
    await writeFile("jr.lock", '{"plugins":{}}');
    assert.deepEqual(Object.keys(await readLock("jr.lock")), []);
  `);
});

test("只给普通执行提供绑定和 Schema；同表未选的资源动作不强制装入调度器", async t => {
  const run = await consumer(t, ["contracts", "schema", "execution", "runtime"]);
  run(`
    import { executeAction, executeBatch } from "@just-run/execution";
    import { createRuntime } from "@just-run/runtime";
    const count = { schema: { type: "string", minLength: 1 }, default: s => s.length };
    const registry = new Map([
      ["count", { version: "1", schema: count.schema, plugin: count }],
      ["gpu", { version: "1", uses: { gpu: 1 }, plugin: { default: () => assert.fail() } }],
      ["read", { version: "1", slots: ["/from"], plugin: { default: () => assert.fail() } }],
    ]);
    assert.equal(await executeAction({ registry }, "count", "abc"), 3);
    const jr = createRuntime({ plugins: { count } });
    try {
      assert.equal(await jr.call("count", "hello"), 5);
      await assert.rejects(jr.call("count", ""), { status: "failed", stage: "execute", message: /schema/ });
    } finally {
      await jr.close();
    }
    const tasks = [{ id: "b", action: "read", input: { from: { $gpu: 1 } }, sources: {} }];
    await assert.rejects(executeBatch({ registry, request: { tasks } }, true), /scheduler-core/);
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
