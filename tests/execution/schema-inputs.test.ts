import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nested } from "../../plugins/contracts/slots.ts";
import { checkSchemas } from "../../plugins/schema/schema.ts";
import { preflight, slotResults } from "../../plugins/schema/preflight.ts";
import { bindingOptions } from "../../plugins/actions/read.ts";
import { readManifest } from "../../plugins/declarations/manifest.ts";
import { object, type Binding, type Json } from "../../plugins/contracts/model.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";

const bad = { $read: "bad" };

function reader() {
  const keys: Json[] = [];
  const reads: Json[] = [];
  const registry = new Map<string, Binding>([
    ["read", {
      version: "1", readOnly: true, schema: { type: "string" },
      plugin: {
        key(input) { keys.push(input); return input; },
        default(input) { reads.push(input); return input === "bad" ? 42 : input; },
      },
    }],
  ]);
  return { keys, reads, registry };
}

async function configured() {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-schema-"));
  const file = join(dir.path, "jr.yaml");
  await writeFile(file, `defs:
  text: {type: string, minLength: 2}
  request:
    type: object
    required: [rows, mode]
    additionalProperties: false
    properties:
      rows: {type: array, items: {$ref: '#/$defs/text'}}
      mode: {enum: [skip, get, call, send, via]}
      via: {$ref: '#/$defs/selector'}
      fixed: {type: object, propertyNames: {const: $read}}
      send: {type: object}
    $defs:
      text: {type: string, minLength: 2}
      selector: {type: object, propertyNames: {$ref: '#/$defs/targets'}, maxProperties: 1}
      targets: {enum: [$read]}
  via: {schema: $/defs/text, resultSchema: $/defs/text}
plugins:
  take:
    slots: [/rows/*, /via, /fixed]
    schema: $/defs/request
    resultSchema: $/defs/text
    callbacks: {/send: $/defs/via}
`);
  const doc = await readManifest(file);
  assert(object(doc) && object(doc.plugins) && object(doc.plugins.take));
  const options = await bindingOptions(doc.plugins.take, dir.path, "take");
  checkSchemas(options, "take");
  const { keys, reads, registry } = reader();
  const sends: Json[] = [];
  registry.set("take", { ...options, plugin: { async default(input, ctx) {
    assert(object(input) && Array.isArray(input.rows));
    if (input.mode === "skip") return "skipped";
    if (input.mode === "call") return ctx.call(input.rows[0], "bad");
    if (input.mode === "via") return ctx.call(input.via ?? input.fixed, "chosen");
    if (input.mode === "send") return ctx.call(input.send, input.rows[0] === "short" ? "x" : input.rows[0]);
    return ctx.get(input.rows[0]);
  } } });
  registry.set("send", {
    version: "1", schema: { type: "string", minLength: 3 }, resultSchema: { type: "string", not: { const: "forbidden" } },
    plugin: { default(input) { sends.push(input); return input === "bad" ? "x" : input; } },
  });
  const runtime = createRuntime(registry);
  const tasks = (mode: string, value: Json, extra = {}) => expand({
    run: { $take: { mode, rows: [value, { $read: "unused" }], ...extra } },
  }, registry);
  const get = async (id: string, value: Json) => (await runtime.run(tasks("get", value), id))[0].result;
  return { runtime, tasks, get, registry, reads, keys, sends };
}

test("预检拒绝已知的非法字段和未绑定目标，未取用分支不求键或执行", async () => {
  const { tasks, registry, runtime, get, reads, keys } = await configured();
  assert.throws(() => preflight(tasks("skip", 42), registry), /rows\/0.*schema/);
  const invalidVariant = expand({
    run: { $take: { mode: "skip", rows: [bad] } },
    variants: { bad: { mode: "invalid" } },
  }, registry);
  assert.throws(() => preflight(invalidVariant, registry), /#\/variants\/bad\/mode.*schema/);
  assert.throws(() => preflight(tasks("skip", bad, { unbound: bad }), registry), /unbound.*schema/);
  assert.throws(() => preflight(tasks("skip", { $read: 42 }), registry), /rows\/0.*read.*schema/);
  assert.throws(() => preflight(tasks("skip", { $missing: {} }), registry), /未绑定/);
  assert.equal((await runtime.run(tasks("skip", bad), "skip"))[0].result, "skipped");
  assert.equal(await get("direct", "good"), "good");
  assert.deepEqual(reads, [], "预检和未取用的分支不能触发求键或执行");
  assert.deepEqual(keys, []);
});

test("取用时才检查槽位结果，无论来自直接求值还是替换实参后的复用", async () => {
  const { get, runtime, tasks, reads } = await configured();
  assert.equal(await get("nested", { $read: "good" }), "good");
  await assert.rejects(get("invalid", bad), /\$take\/rows\/0.*schema/);
  await assert.rejects(runtime.run(tasks("call", { $read: "ok" }), "replace"), /\$take\/rows\/0.*schema/);
  assert.deepEqual(reads, ["good", "bad"]);
});

test("同键并发只执行一次，但每个等待方仍按自己的结果契约验收", async () => {
  const { registry, reads } = reader();
  const runtime = createRuntime(registry);
  const strict = new Map(registry);
  const read = registry.get("read");
  assert(read);
  strict.set("read", { ...read, resultSchema: { type: "number" } });
  const signal = new AbortController().signal;
  const first = runtime.call("read", "shared", signal);
  const waiting = runtime.call("read", "shared", signal, strict);
  const [result] = await Promise.all([first, assert.rejects(waiting, /read.*resultSchema/)]);
  assert.equal(result, "shared");
  assert.deepEqual(reads, ["shared"]);
});

test("propertyNames 校验目标名而非返回的字符串，含经 $ref 声明的选择器", async () => {
  const { tasks, registry, runtime } = await configured();
  for (const field of ["via", "fixed"]) {
    const wrong = tasks("skip", bad, { [field]: { $send: "valid" } });
    assert.throws(() => preflight(wrong, registry), new RegExp(field + ".*schema"));
    const via = tasks("via", bad, { [field]: { $read: "placeholder" } });
    assert.equal((await runtime.run(via, "select-" + field))[0].result, "chosen");
  }
});

test("回调和目标各自校验运行时的实参和结果，拒绝的实参不执行", async () => {
  const { runtime, tasks, sends } = await configured();
  const send = (text: string) => runtime.run(tasks("send", text, { send: { $send: {} } }), text);
  await assert.rejects(send("short"), /回调输入.*schema/);
  await assert.rejects(send("ok"), /\$send.*schema/);
  await assert.rejects(send("bad"), /回调返回.*resultSchema/);
  await assert.rejects(send("forbidden"), /\$send.*resultSchema/);
  assert.equal((await send("valid"))[0].result, "valid");
  assert.deepEqual(sends, ["bad", "forbidden", "valid"]);
});

const string = { properties: { text: { type: "string" } } };
const number = { properties: { text: { type: "number", maximum: 20 } } };

for (const branch of [{ oneOf: [string, number] }, { if: string, then: string, else: { required: ["unit"] } }]) {
  test(("oneOf" in branch ? "oneOf" : "if/then") + " 按已取用的槽位判断，不能等所有槽位求值", async () => {
    const { registry: bindings, reads, keys } = reader();
    bindings.set("pick", {
      version: "1", slots: ["/text", "/unused"],
      schema: { type: "object", properties: { skip: { type: "boolean" } }, ...branch },
      plugin: { default(input, ctx) {
        assert(object(input));
        return input.skip ? "skipped" : ctx.get(input.text);
      } },
    });
    const request = (text: Json, skip: Json = false) => expand({
      run: { $pick: { text, skip, unused: { $read: "unused" } } },
    }, bindings);
    const run = createRuntime(bindings);
    assert.throws(() => preflight(request(bad, 1), bindings), /skip.*schema/);
    assert.throws(() => preflight(request(42), bindings), /schema/);
    assert.equal((await run.run(request("hello"), "direct"))[0].result, "hello");
    assert.equal((await run.run(request(bad, true), "skip"))[0].result, "skipped");
    assert.deepEqual(reads, []);
    assert.deepEqual(keys, []);
    assert.equal((await run.run(request({ $read: "hello" }), "get"))[0].result, "hello");
    await assert.rejects(run.run(request(bad), "invalid"), /\$pick.*schema/);
    assert.deepEqual(reads, ["hello", "bad"]);
  });
}

const measured = { $ref: "#/$defs/measured" };
const alternatives = {
  type: "object", $defs: { measured: { type: "object", ...number, required: ["unit"] } },
  anyOf: [measured, { ...string, required: ["label"] }],
};
const pick = { version: "1", slots: ["/text"], plugin: { default: () => null } };

test("anyOf 有未定分支时暂缓判断，但同一引用作为独立约束仍须校验", () => {
  const { registry: tagged, reads, keys } = reader();
  const preview = (fields: { label?: string; unit?: string }) =>
    preflight(expand({ run: { $pick: { text: bad, ...fields } } }, tagged), tagged);
  tagged.set("pick", { ...pick, schema: alternatives });
  preview({ label: "title" });
  assert.throws(() => preview({}), /\$pick.*schema/);
  // 同一 $ref 另作独立约束时，不能连同 anyOf 中的分支错误一起延后。
  tagged.set("pick", { ...pick, schema: { ...alternatives, allOf: [measured] } });
  assert.throws(() => preview({ label: "title" }), /\$pick.*schema.*unit/);
  preview({ unit: "ms" });
  assert.deepEqual(keys, []);
  assert.deepEqual(reads, []);
});

test("多条联合条件共享豁免时，已取用的 x 与固定字段错误不能被未取用的 y 掩盖", () => {
  const { registry: tagged } = reader();
  const exempt = { $ref: "#/$defs/exempt" };
  const integers = {
    ...pick, slots: ["/x", "/y"],
    schema: {
      type: "object", $defs: { exempt: {
        type: "object", required: ["exempt"], properties: { exempt: { type: "boolean" } },
      } },
      allOf: [
        { properties: { fixed: exempt } },
        { anyOf: [{ properties: { x: { type: "integer" } } }, exempt, exempt] },
        { anyOf: [{ properties: { y: { type: "integer" } } }, exempt] },
      ],
    },
  };
  const input = { x: bad, y: { $read: "unused" }, fixed: { exempt: true } };
  tagged.set("pick", integers);
  const checkIntegers = (input: Json) => preflight([{ id: "row", action: "pick", input, sources: {} }], tagged);
  checkIntegers(input);
  // 根上的豁免可等取值，fixed 的独立引用不能随它撤回，包括引用内部的字段错误。
  assert.throws(() => checkIntegers({ ...input, fixed: {} }), /fixed.*schema.*exempt/);
  checkIntegers({ ...input, exempt: 1 });
  assert.throws(() => checkIntegers({ ...input, exempt: 1, fixed: { exempt: 1 } }), /fixed\/exempt.*schema/);
  const fill = slotResults(integers, input, nested(integers, input), "row");
  assert(fill);
  assert.throws(() => fill("/x", "wrong"), /row\/x.*schema/);
  fill("/x", 1);
  fill("/y", 2);
});

test("数组联合约束在首项已排除所有分支时立即拒绝，不必读其余元素", () => {
  const { registry: tagged } = reader();
  const series = { ...pick, slots: ["/rows/*"], schema: {
    type: "object", properties: { rows: { type: "array", anyOf: [
      { items: { type: "integer" } }, { items: { type: "string" } },
    ] } },
  } };
  const rows = { rows: [bad, { $read: "unused" }] };
  tagged.set("pick", series);
  preflight([{ id: "series", action: "pick", input: rows, sources: {} }], tagged);
  const accept = slotResults(series, rows, nested(series, rows), "series");
  assert(accept);
  assert.throws(() => accept("/rows/0", true), /rows\/0.*schema/);
});

test("嵌套联合的未定分支不影响相邻字段对同一引用的独立校验", () => {
  const { registry: tagged, reads, keys } = reader();
  tagged.set("pick", {
    ...pick, slots: ["/row/text"],
    schema: {
      type: "object", $defs: alternatives.$defs,
      properties: {
        fixed: measured,
        row: { type: "object", anyOf: [{ anyOf: alternatives.anyOf }, { ...string, required: ["other"] }] },
      },
    },
  });
  const withFixed = (fixed: Json) => preflight(expand({
    run: { $pick: { fixed, row: { text: bad, label: "title" } } },
  }, tagged), tagged);
  withFixed({ text: 1, unit: "ms" });
  assert.throws(() => withFixed({ text: 1 }), /fixed.*schema.*unit/);
  assert.deepEqual(reads, []);
  assert.deepEqual(keys, []);
});
