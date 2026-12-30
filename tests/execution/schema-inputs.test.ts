import assert from "node:assert/strict";
import { test } from "node:test";
import { object, type Binding, type Json } from "../../plugins/contracts/model.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { preflight } from "../../plugins/schema/preflight.ts";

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

const take: Binding = {
  version: "1", slots: ["/rows/*"],
  schema: {
    type: "object", $defs: { text: { type: "string" } },
    properties: {
      rows: { type: "array", anyOf: [
        { items: { $ref: "#/$defs/text" } }, { items: { type: "object", required: ["file"] } },
      ] },
      limit: { type: "integer" },
    },
  },
  plugin: { default(input, ctx) {
    assert(object(input) && Array.isArray(input.rows));
    return ctx.get(input.rows[0]);
  } },
};

test("待取值不能掩盖变体错误、未绑定目标和子调用的非法实参", () => {
  const { registry } = reader();
  registry.set("take", take);
  const preview = (row: Json, limit: Json) => preflight(expand({
    run: { $take: { rows: [row], limit: 1 } }, variants: { edited: { limit } },
  }, registry), registry);
  preview(bad, 1);
  assert.throws(() => preview(bad, "x"), /#\/variants\/edited\/limit.*schema/);
  assert.throws(() => preview({ $read: 42 }, 1), /rows\/0.*read.*schema/);
  assert.throws(() => preview({ $missing: {} }, 1), /未绑定/);
});

test("未取用的槽位不求键；命中缓存也要校验取回的值", async () => {
  const { registry, keys, reads } = reader();
  registry.set("take", take);
  const runtime = createRuntime(registry);
  const signal = new AbortController().signal;
  const get = (value: Json) => runtime.call("take", { rows: [value, { $read: "unused" }] }, signal);
  assert.equal(await get("direct"), "direct");
  assert.deepEqual(keys, []);
  assert.equal(await get({ $read: "good" }), "good");
  assert.equal(await runtime.call("read", "bad", signal), 42);
  await assert.rejects(get(bad), /\$take\/rows\/0.*schema/);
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

test("回调与目标各自校验实参和结果，拒绝的实参不能外发", async () => {
  const sent: Json[] = [];
  const text = { type: "string", minLength: 2 };
  const registry = new Map<string, Binding>([
    ["route", {
      version: "1", callbacks: { "/via": { schema: text, resultSchema: text } },
      plugin: { default(input, ctx) {
        assert(object(input));
        return ctx.call(input.via, input.text);
      } },
    }],
    ["send", {
      version: "1", schema: { type: "string", minLength: 3 }, resultSchema: { not: { const: "forbidden" } },
      plugin: { default(input) { sent.push(input); return input === "bad" ? "x" : input; } },
    }],
  ]);
  const runtime = createRuntime(registry);
  const signal = new AbortController().signal;
  const send = (text: string) => runtime.call("route", { text, via: { $send: {} } }, signal);
  await assert.rejects(send("x"), /回调输入.*schema/);
  await assert.rejects(send("ok"), /\$send.*schema/);
  await assert.rejects(send("bad"), /回调返回.*resultSchema/);
  await assert.rejects(send("forbidden"), /\$send.*resultSchema/);
  assert.equal(await send("valid"), "valid");
  assert.deepEqual(sent, ["bad", "forbidden", "valid"]);
});

test("联合条件可等槽位取值，但不能吞掉同一引用的独立约束", () => {
  const { registry } = reader();
  const measured = { $ref: "#/$defs/measured" };
  const schema = {
    type: "object", $defs: { measured: {
      type: "object", properties: { text: { type: "number" } }, required: ["unit"],
    } },
    anyOf: [measured, { properties: { text: { type: "string" } }, required: ["label"] }],
  };
  const pick = { version: "1", slots: ["/text"], plugin: { default: () => null } };
  const preview = (fields: { label?: string; unit?: string }) =>
    preflight(expand({ run: { $pick: { text: bad, ...fields } } }, registry), registry);
  registry.set("pick", { ...pick, schema });
  preview({ label: "title" });
  assert.throws(() => preview({}), /\$pick.*schema/);
  registry.set("pick", { ...pick, schema: { ...schema, allOf: [measured] } });
  assert.throws(() => preview({ label: "title" }), /\$pick.*schema.*unit/);
  preview({ unit: "ms" });
});
