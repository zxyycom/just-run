// node workflows/discovery.ts：只读发现，HTTPS 由进程内样本提供。
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { queryEntries } from "../src/discovery.ts";
import { locked, releaseMetadata } from "../src/install-release.ts";

await using tmp = await mkdtempDisposable(join(tmpdir(), "jr discovery-"));
async function put(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value));
}

// 观察与 CLI 相同的 JSON 边界，避免把省略的可选字段当成已返回的数据。
async function query(kind: "project" | "plugin", options: Parameters<typeof queryEntries>[1], file?: string) {
  return JSON.parse(JSON.stringify(await queryEntries(kind, { launcher: "jr", ...options }, file)));
}

const schema = { type: "object", properties: { key: { type: "string" } } };
const action = { module: "internal.mjs", schema, example: "run: {${name}: {key: a}}", help: "按键查询" };

await test("本地同名动作和结构化命令都可发现，列表精简，详情不泄露执行入口", async () => {
  process.env.JR_HOME = join(tmp.path, "empty-home");
  const file = join(tmp.path, "app/jr.yaml");
  await put(file, {
    name: "app", description: "查阅", plugins: { hidden: "./hidden.mjs" },
    exports: {
      actions: { lookup: action },
      cli: { lookup: { help: "入口 {name}，使用 {cli} get 查询", commands: {
        get: { alias: "g", call: "./internal.mjs#read" },
      } } },
    },
  });
  const list = await query("plugin", {}, file);
  const common = { name: "lookup", project: "app", version: "local", description: "查阅" };
  const byKind = (a: { kind: string }, b: { kind: string }) => a.kind.localeCompare(b.kind);
  assert.deepEqual(list.sort(byKind), [{ ...common, kind: "action" }, { ...common, kind: "cli" }]);
  const details = await query("plugin", { name: "lookup" }, file);
  assert.partialDeepStrictEqual(details.sort(byKind), [
    { ...common, kind: "action", schema, help: "按键查询", example: "run: {$lookup: {key: a}}", examples: [action.example] },
    { ...common, kind: "cli", help: "入口 lookup，使用 jr lookup get 查询", commands: [{ name: "get" }] },
  ]);
  assert.equal(details.length, 2);
  assert.doesNotMatch(JSON.stringify(details), /internal\.mjs|hidden|manifest|targets/);
  assert.equal((await query("plugin", { name: "lookup", kind: "action" }, file)).kind, "action");
  const child = await query("plugin", { name: "lookup", path: "g" }, file);
  assert.equal(child.invocation, "jr lookup g");
  assert.deepEqual(child.declaration.path, ["get"]);
  await assert.rejects(query("plugin", { name: "lookup", path: "absent" }, file), /lookup.*找不到子命令.*absent/);
  await assert.rejects(query("plugin", { name: "lookup", kind: "action", path: "g" }, file), /--path.*cli/);
});

await test("命令详情用最终名称补全相对示例，保留完整示例和显式 example", async () => {
  process.env.JR_HOME = join(tmp.path, "examples-home");
  const file = join(tmp.path, "consumer/jr.yaml");
  await put(file, { plugins: { book: "./tools.yaml" } });
  await put(join(tmp.path, "consumer/tools.yaml"), { exports: { cli: {
    notes: { examples: ["get A", "get B"], "get <id>": "./read.mjs" },
    list: { examples: "{cli} A", "<id>": "./list.mjs" },
    read: { examples: ["read A"], "<id>": "./read.mjs" },
    save: { example: "{cli} A", examples: ["B"], "<id>": "./save.mjs" },
  } } });
  assert.equal((await query("plugin", { name: "book.notes" }, file)).example, "jr book.notes get A");
  assert.equal((await query("plugin", { name: "book.list" }, file)).example, "jr book.list A");
  assert.equal((await query("plugin", { name: "book.read" }, file)).example, "jr book.read A");
  const save = await query("plugin", { name: "book.save" }, file);
  assert.equal(save.example, "jr book.save A");
  assert.deepEqual(save.examples, ["jr book.save B"]);
});

await test("入口详情保留结构化输入，挂载只改写文本示例", async () => {
  process.env.JR_HOME = join(tmp.path, "literal-home");
  const file = join(tmp.path, "literal/jr.yaml");
  const input = { module: "$/defs/missing {name} {cli}" };
  const actionInput = { ...input, $: "{name}", nested: [{ $ref: "#/missing" }, false, null] };
  const tools = join(tmp.path, "literal/tools.yaml");
  await put(file, { plugins: { book: "./tools.yaml" }, exports: { cli: {
    show: "book#cli/read", edit: "book#cli/save", more: "book#cli/list",
  } } });
  await put(tools, {
    name: "tools", example: { args: ["profiles"] },
    exports: {
      actions: { lookup: { module: "./private.mjs", example: actionInput } },
      cli: {
        read: { examples: [input, "read A"], "<module>": "./read.mjs" },
        save: { example: input, examples: ["B"], "<module>": "./save.mjs" },
        list: { examples: ["all", input], "<module>": "./list.mjs" },
        raw: "./raw.mjs",
      },
    },
  });
  const info = (name: string, source = file) => query("plugin", { name }, source);
  assert.partialDeepStrictEqual(await info("lookup", tools), {
    kind: "action", name: "lookup", project: "tools", version: "local", description: "", example: actionInput, examples: [actionInput],
  });
  const viaAlias = await query("plugin", { alias: "book", name: "lookup" }, file);
  assert.equal(viaAlias.name, "book.lookup");
  assert.deepEqual(viaAlias.examples, [actionInput]);
  assert(!("schema" in viaAlias || "resultSchema" in viaAlias));
  const show = await info("show");
  assert.deepEqual(show.examples, [input, "jr show A"]);
  assert.deepEqual(show.example, input);
  assert.deepEqual((await info("edit")).example, input);
  assert.equal((await info("more")).example, "jr more all");
  assert.deepEqual((await info("raw", tools)).example, { args: ["profiles"] });
});

await test("单数数组仍是一例；复数、显式空和项目回退分明，不拆解业务字段", async () => {
  const file = join(tmp.path, "fields/jr.yaml");
  const input = { input: [1], expected: false };
  const actions = {
    many: { module: "./a.mjs", example: ["legacy"], examples: [input, null, 0, false] },
    single: { module: "./a.mjs", example: [1, 2] },
    none: { module: "./a.mjs", examples: [] },
    fallback: "./a.mjs",
  };
  await put(file, { examples: [[0]], exports: { actions } });
  const info = (name: string) => query("plugin", { name }, file);
  const many = await info("many");
  assert.deepEqual(many.example, ["legacy"]);
  assert.deepEqual(many.examples, [input, null, 0, false]);
  assert.deepEqual((await info("single")).examples, [[1, 2]]);
  assert.deepEqual((await info("fallback")).examples, [[0]]);
  const none = await info("none");
  assert.deepEqual(none.examples, []);
  assert(!("example" in none));
  await put(file, { exports: { actions: { bad: { module: "./a.mjs", examples: input } } } });
  await assert.rejects(info("bad"), /jr.yaml.*actions.bad.examples.*数组/);
});

await test("项目清单按别名查源码依赖，显示真实目录且不加载模块", async () => {
  const file = join(tmp.path, "member/jr.yaml");
  // 靠前的项目恰好叫 book，不能抢走使用方明确声明的别名。
  await put(file, { plugins: { other: "../other/jr.yaml", book: "../lib/jr.yaml" } });
  await put(join(tmp.path, "other/jr.yaml"), { name: "book" });
  const source = join(tmp.path, "lib/jr.yaml");
  await put(source, {
    name: "notes", version: "1.0.0", defaultAction: "count", examples: [false], exports: { actions: { count: "./missing.mjs" } },
  });
  const row = await query("project", { name: "book" }, file);
  assert.partialDeepStrictEqual(row, {
    alias: "book", source, directory: dirname(source), name: "notes", version: "1.0.0",
    defaultAction: "count", examples: [false], entries: [{ kind: "action", name: "count" }],
  });
  assert(!("packageVersion" in row));
  assert.equal(row.entries.length, 1);
  const call = await query("plugin", { name: "book" }, file);
  assert.equal(call.declaration.name, "count");
  assert.deepEqual(call.examples, [false]);
});

await test("全局清单分别改名两个同名命令，只按挂载名发现，不导入实现", async () => {
  const home = process.env.JR_HOME = join(tmp.path, "custom-home");
  for (const name of ["left", "right"]) {
    await put(join(home, name + ".yaml"), { exports: { cli: {
      show: { description: name, commands: { read: "./missing.mjs" } }, hidden: "./private.mjs",
    } } });
  }
  await put(join(home, "jr.yaml"), {
    plugins: { a: "./left.yaml", b: "./right.yaml" },
    exports: { cli: { one: "a#cli/show", two: "b#cli/show" } },
  });
  const list = await query("plugin", {});
  assert.deepEqual(list.map((item: { name: string }) => item.name).sort(), ["one", "two"]);
  assert.equal((await query("plugin", { name: "two" })).description, "right");
  await assert.rejects(query("plugin", { name: "hidden" }), /找不到公开入口.*hidden/);
});

// 故意不提供依赖、模块或外置 Schema，发现只需要入口所在的发行清单。
const release = {
  name: "store", version: "2.0.0", description: "归档", plugins: { private: "./child.yaml" },
  example: { args: ["profiles", "{name}", "$/defs/missing"] },
  defs: { shared: { ...action, resultSchema: "./out.json" } },
  exports: { actions: { lookup: "$/defs/shared" }, cli: { save: "internal.mjs" } },
  artifacts: { default: {
    "internal.mjs": { url: "./internal.mjs", sha256: "a".repeat(64) },
    "out.json": { url: "./out.json", sha256: "b".repeat(64) },
  } },
};

await test("发行锁往返保留旧版字节；新样本与服务声明只在声明时写回", () => {
  const file = "sample.yaml";
  const source = {
    name: "book", version: "1.0.0", example: ["old"], defaultAction: "count",
    exports: { actions: { count: "internal.mjs" } }, artifacts: release.artifacts,
  };
  const legacy = JSON.stringify({
    source: file, name: "book", version: "1.0.0", example: ["old"], defaultAction: "count",
    exports: { ...source.exports, cli: {} }, platform: "default", artifacts: release.artifacts.default, plugins: {},
  });
  assert.equal(JSON.stringify(releaseMetadata(source, file).pin), legacy);
  assert.equal(JSON.stringify(locked(legacy, "jr.lock")), legacy);
  const updated = {
    ...source, examples: [[1, 2], null], defaultService: "lab",
    exports: { ...source.exports, services: { lab: { actions: ["count"] } }, triggers: { tick: { action: "count" } } },
  };
  const current = releaseMetadata(updated, file).pin;
  assert.partialDeepStrictEqual(current, {
    examples: updated.examples, defaultService: "lab",
    exports: { services: updated.exports.services, triggers: updated.exports.triggers },
  });
  assert.equal(JSON.stringify(locked(JSON.stringify(current), "jr.lock")), JSON.stringify(current));
  assert.throws(() => releaseMetadata({ ...updated, defaultService: "other" }, file), /defaultService.*other.*services/);
  assert.throws(() => releaseMetadata({ ...updated, exports: { ...updated.exports, services: { lab: 1 } } }, file), /exports.services.lab/);
});

await test("指定目录源查询项目和入口，展开清单声明，不安装、不回退", async () => {
  const home = process.env.JR_HOME = join(tmp.path, "directory-home");
  await put(join(home, "sources/local/store/jr.yaml"), release);
  const source = "local";
  const project = { name: "store", source, version: "2.0.0", description: "归档" };
  assert.deepEqual(await query("project", { source }), [project]);
  const info = await query("project", { name: "store", source });
  assert.deepEqual(info.entries.map((item: { name: string }) => item.name).sort(), ["lookup", "save"]);
  const lookup = await query("plugin", { name: "lookup", source });
  assert.partialDeepStrictEqual(lookup, {
    project: "store", source: "local", schema, resultSchema: "./out.json", example: "run: {$lookup: {key: a}}",
  });
  assert(!("module" in lookup) && !("spec" in lookup));
  assert.deepEqual((await query("plugin", { name: "save", source })).example, release.example);
  await assert.rejects(query("project", { name: "store", source: "official" }), /store.*official/);
  await assert.rejects(query("project", { name: "..", source }), /名称无效/);
  await assert.rejects(query("plugin", { version: "2.0.0" }), /--version.*--project/);
  assert.deepEqual(await readdir(home), ["sources"]);
});

await test("HTTPS 按项目定向查询；同名入口跨项目完整返回，只读取索引和清单", async t => {
  const home = process.env.JR_HOME = join(tmp.path, "https-home");
  const index = "https://fixture.invalid/index.yaml";
  const first = "https://fixture.invalid/v2/store.yaml";
  const second = "https://fixture.invalid/other.yaml";
  await put(join(home, "sources.yaml"), { sources: [{ name: "team", url: index }] });
  const requests = new Set<string>();
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const { method, url } = new Request(...args);
    requests.add(method + " " + url);
    if (url === index) return Response.json({ plugins: { store: "v2/store.yaml", other: "other.yaml" } });
    if (url === first) return Response.json(release);
    if (url === second) return Response.json({ ...release, name: "other", exports: { cli: { lookup: "internal.mjs" } } });
    throw new Error("越界请求：" + url);
  });
  const source = "team";
  const info = await query("project", { name: "store", source });
  assert.equal(info.source, "team");
  assert.deepEqual(requests, new Set(["GET " + index, "GET " + first]));
  requests.clear();
  const list = await query("plugin", { source });
  assert.deepEqual(list.map((item: { project: string; name: string }) => [item.project, item.name]).sort(),
    [["other", "lookup"], ["store", "lookup"], ["store", "save"]]);
  for (const item of list) assert(!("schema" in item || "example" in item || "examples" in item || "help" in item));
  const details = await query("plugin", { name: "lookup", source });
  assert.deepEqual(details.map((item: { project: string }) => item.project).sort(), ["other", "store"]);
  assert.deepEqual(requests, new Set(["GET " + index, "GET " + first, "GET " + second]));
  assert.deepEqual(await readdir(home), ["sources.yaml"]);
});
