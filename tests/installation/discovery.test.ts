import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import { queryDependencies, queryEntries } from "../../plugins/manager/discovery.ts";
import { locked, releaseMetadata } from "../../plugins/sources/release.ts";
import { object } from "../../plugins/contracts/model.ts";
import { projectWorkspace } from "../support/workspace.ts";

// 观察与 CLI 相同的 JSON 边界，避免把省略的可选字段当成已返回的数据。
async function json(result: Promise<unknown>): Promise<unknown> {
  return JSON.parse(JSON.stringify(await result));
}

function query(options: Parameters<typeof queryEntries>[0], file?: string) {
  return json(queryEntries({ launcher: "jr", ...options }, file));
}

function deps(...args: Parameters<typeof queryDependencies>) {
  return json(queryDependencies(...args));
}

function detail(value: unknown) {
  assert(object(value));
  return value;
}

function assertNoExamples(entry: Record<string, unknown>) {
  assert(!("example" in entry || "examples" in entry));
}

function rows(value: unknown) {
  assert(Array.isArray(value) && value.every(object));
  return value;
}

const schema = { type: "object", properties: { key: { type: "string" } } };
const action = { module: "internal.mjs", schema, example: "run: {${name}: {key: a}}", help: "按键查询" };

test("本地同名动作和结构化命令都可发现，列表精简，详情不泄露执行入口", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("app/jr.yaml", {
    name: "app", description: "查阅", plugins: { hidden: "./hidden.mjs" },
    exports: {
      actions: { lookup: action },
      cli: { lookup: { help: "入口 {name}，使用 {cli} get 查询", commands: {
        get: { alias: "g", call: "./internal.mjs#read" },
      } } },
    },
  });
  const list = rows(await query({}, file));
  const common = { name: "lookup", provider: "app", version: "local", description: "" };
  assert.equal(list.length, 2);
  assert.deepEqual(new Set(list), new Set([{ ...common, kind: "action" }, { ...common, kind: "cli" }]));
  const details = rows(await query({ name: "lookup" }, file));
  assert.equal(details.length, 2);
  assert.partialDeepStrictEqual(details.find(item => item.kind === "action"), {
    ...common, schema, help: "按键查询", example: "run: {$lookup: {key: a}}", examples: [action.example],
  });
  assert.partialDeepStrictEqual(details.find(item => item.kind === "cli"), {
    ...common, help: "入口 lookup，使用 jr lookup get 查询", commands: [{ name: "get" }],
  });
  assert.doesNotMatch(JSON.stringify(details), /"(?:hidden|manifest|targets)"|(?:internal|hidden)\.mjs(?:#read)?"/);
  assert.equal(detail(await query({ name: "lookup", kind: "action" }, file)).kind, "action");
  const child = detail(await query({ name: "lookup", path: "g" }, file));
  assert.equal(child.invocation, "jr lookup g");
  assert(object(child.declaration));
  assert.deepEqual(child.declaration.path, ["get"]);
  await assert.rejects(query({ name: "lookup", path: "absent" }, file), /lookup.*找不到子命令.*absent/);
  await assert.rejects(query({ name: "lookup", kind: "action", path: "g" }, file), /--path.*cli/);
});

test("命令详情用最终名称补全相对示例，保留完整示例和显式 example", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("consumer/jr.yaml", { plugins: { book: "./tools.yaml" }, exports: { cli: {
    browse: "book#cli/notes", all: "book#cli/list", view: "book#cli/read", write: "book#cli/save",
  } } });
  await put("consumer/tools.yaml", { exports: { cli: {
    notes: { examples: ["get A", "get B"], "get <id>": "./read.mjs" },
    list: { examples: "{cli} A", "<id>": "./list.mjs" },
    read: { examples: ["read A"], "<id>": "./read.mjs" },
    save: { example: "{cli} A", examples: ["B"], "<id>": "./save.mjs" },
  } } });
  assert.equal(detail(await query({ name: "browse" }, file)).example, "jr browse get A");
  assert.equal(detail(await query({ name: "all" }, file)).example, "jr all A");
  assert.equal(detail(await query({ name: "view" }, file)).example, "jr view A");
  const save = detail(await query({ name: "write" }, file));
  assert.equal(save.example, "jr write A");
  assert.deepEqual(save.examples, ["jr write B"]);
});

test("入口详情保留结构化输入，挂载只改写文本示例", async t => {
  const { put } = await projectWorkspace(t);
  const input = { module: "$/defs/missing {name} {cli}" };
  const actionInput = { ...input, $: "{name}", nested: [{ $ref: "#/missing" }, false, null] };
  const file = await put("literal/jr.yaml", { description: "使用方", plugins: { book: "./tools.yaml" }, exports: { cli: {
    show: "book#cli/read", edit: "book#cli/save", more: "book#cli/list",
  } } });
  const tools = await put("literal/tools.yaml", {
    name: "tools", description: "提供方", example: { args: ["profiles"] },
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
  const info = async (name: string, source = file) => detail(await query({ name }, source));
  assert.partialDeepStrictEqual(await info("lookup", tools), {
    kind: "action", name: "lookup", provider: "tools", version: "local", description: "", example: actionInput, examples: [actionInput],
  });
  const viaAlias = detail(await query({ from: "book", name: "lookup" }, file));
  assert.equal(viaAlias.name, "book.lookup");
  assert.deepEqual(viaAlias.examples, [actionInput]);
  assert(!("schema" in viaAlias || "resultSchema" in viaAlias));
  const show = await info("show");
  assert.equal(show.description, "");
  assert.deepEqual(show.examples, [input, "jr show A"]);
  assert.deepEqual(show.example, input);
  assert.deepEqual((await info("edit")).example, input);
  assert.equal((await info("more")).example, "jr more all");
  assertNoExamples(await info("raw", tools));
});

test("单数数组仍是一例；入口样本区分显式空和省略，不沿用项目样本", async t => {
  const { put } = await projectWorkspace(t);
  const input = { input: [1], expected: false };
  const actions = {
    many: { module: "./a.mjs", example: ["legacy"], examples: [input, null, 0, false] },
    single: { module: "./a.mjs", example: [1, 2] },
    none: { module: "./a.mjs", examples: [] },
    omitted: "./a.mjs",
  };
  const file = await put("fields/jr.yaml", { examples: [[0]], exports: { actions } });
  const info = async (name: string) => detail(await query({ name }, file));
  const many = await info("many");
  assert.deepEqual(many.example, ["legacy"]);
  assert.deepEqual(many.examples, [input, null, 0, false]);
  assert.deepEqual((await info("single")).examples, [[1, 2]]);
  assertNoExamples(await info("omitted"));
  const none = await info("none");
  assert.deepEqual(none.examples, []);
  assert(!("example" in none));
  await put("fields/jr.yaml", { exports: { actions: { bad: { module: "./a.mjs", examples: input } } } });
  await assert.rejects(info("bad"), /jr.yaml.*actions.bad.examples.*数组/);
});

test("项目清单按别名查源码依赖，显示真实目录且不加载模块", async t => {
  const { put } = await projectWorkspace(t);
  // 靠前的项目恰好叫 book，不能抢走使用方明确声明的别名。
  const file = await put("member/jr.yaml", { plugins: { other: "../other/jr.yaml", book: "../lib/jr.yaml" } });
  await put("other/jr.yaml", { name: "book" });
  const source = await put("lib/jr.yaml", {
    name: "notes", version: "1.0.0", defaultAction: "count", examples: [false], exports: { actions: { count: "./missing.mjs" } },
  });
  const row = detail(await deps({ alias: "book" }, file));
  assert.partialDeepStrictEqual(row, {
    alias: "book", source, directory: dirname(source), name: "notes", version: "1.0.0",
    defaultAction: "count", examples: [false], entries: [{ kind: "action", name: "count" }],
  });
  assert(!("packageVersion" in row));
  assert.equal(rows(row.entries).length, 1);
  await assert.rejects(query({ name: "book", kind: "action" }, file), /未公开动作.*book/);
  const call = detail(await query({ from: "book", name: "count", kind: "action" }, file));
  assert.partialDeepStrictEqual(call, { name: "book.count", defaultAction: "count", declaration: { name: "count" } });
  assertNoExamples(call);
});

test("全局清单分别改名两个同名命令，只按挂载名发现，不导入实现", async t => {
  const { put } = await projectWorkspace(t);
  for (const name of ["left", "right"]) {
    await put("home/" + name + ".yaml", { exports: { cli: {
      show: { description: name, commands: { read: "./missing.mjs" } }, hidden: "./private.mjs",
    } } });
  }
  await put("home/jr.yaml", {
    plugins: { a: "./left.yaml", b: "./right.yaml" },
    exports: { cli: { one: "a#cli/show", two: "b#cli/show" } },
  });
  const list = rows(await query({}));
  assert.deepEqual(list.map(item => item.name).sort(), ["one", "two"]);
  assert.equal(detail(await query({ name: "two" })).description, "right");
  await assert.rejects(query({ name: "hidden" }), /找不到公开入口.*hidden/);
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

test("发行锁往返保留旧版字节；新样本与服务声明只在声明时写回", () => {
  const file = "sample.yaml";
  const source = {
    name: "book", version: "1.0.0", example: ["old"], defaultAction: "count",
    exports: { actions: { count: "internal.mjs" } }, artifacts: release.artifacts,
  };
  // 安装缓存按锁项序列化后的摘要定位；增补声明不能使旧版缓存失效。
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

test("指定目录源查询项目和入口，展开清单声明，不安装、不回退", async t => {
  const { home, put } = await projectWorkspace(t);
  await put("home/sources/local/store/jr.yaml", release);
  const source = "local";
  const project = { name: "store", source, version: "2.0.0", description: "归档" };
  assert.deepEqual(await deps({ source }), [project]);
  const info = detail(await deps({ alias: "store", source }));
  assert.deepEqual(rows(info.entries).map(item => item.name).sort(), ["lookup", "save"]);
  const lookup = detail(await query({ name: "lookup", source }));
  assert.partialDeepStrictEqual(lookup, {
    provider: "store", source: "local", schema, resultSchema: "./out.json", example: "run: {$lookup: {key: a}}",
  });
  assert(!("module" in lookup) && !("spec" in lookup));
  assert.deepEqual(info.example, release.example);
  const save = detail(await query({ name: "save", source }));
  assert.equal(save.description, "");
  assertNoExamples(save);
  await assert.rejects(deps({ alias: "store", source: "official" }), /store.*official/);
  await assert.rejects(deps({ alias: "..", source }), /名称无效/);
  await assert.rejects(query({ version: "2.0.0" }), /--version.*--in/);
  assert.deepEqual(await readdir(home), ["sources"]);
});

test("HTTPS 按项目定向查询；同名入口跨项目完整返回，只读取索引和清单", async t => {
  const { home, put } = await projectWorkspace(t);
  const index = "https://fixture.invalid/index.yaml";
  const first = "https://fixture.invalid/v2/store.yaml";
  const second = "https://fixture.invalid/other.yaml";
  await put("home/sources.yaml", { sources: [{ name: "team", url: index }] });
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
  const info = detail(await deps({ alias: "store", source }));
  assert.equal(info.source, "team");
  assert.deepEqual(requests, new Set(["GET " + index, "GET " + first]));
  requests.clear();
  const list = rows(await query({ source }));
  assert.deepEqual(list.map(item => [item.provider, item.name]).sort(),
    [["other", "lookup"], ["store", "lookup"], ["store", "save"]]);
  for (const item of list) assert(!("schema" in item || "example" in item || "examples" in item || "help" in item));
  const details = rows(await query({ name: "lookup", source }));
  assert.deepEqual(details.map(item => item.provider).sort(), ["other", "store"]);
  assert.deepEqual(requests, new Set(["GET " + index, "GET " + first, "GET " + second]));
  assert.deepEqual(await readdir(home), ["sources.yaml"]);
});
