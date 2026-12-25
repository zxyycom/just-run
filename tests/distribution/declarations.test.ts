import assert from "node:assert/strict";
import { test } from "node:test";
import declarations from "../../plugins/declarations/index.ts";
import { preflight } from "../../packages/runtime/core/bindings.ts";
import { object, type Binding, type Json } from "../../packages/runtime/core/model.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../packages/runtime/core/runtime.ts";
import { projectWorkspace } from "../support/workspace.ts";

const text = { type: "string" };
const callbacks = { "/upload": { schema: text, resultSchema: text } };

const strict = { $strict: {} };
const loose = { $loose: {} };

test("从 .ts 和 .d.ts 静态生成一致的帮助与回调，预检区分普通槽位与回调占位", async t => {
  const { put } = await projectWorkspace(t);
  const source = `
    export interface GenerateInput {
      image: string
      /** 上传素材并返回地址。 */
      upload: (source: string) => Promise<string>
    }
    export interface Unsupported { media: { size: bigint } }
  `;
  const ts = await put("input.ts", source + 'throw new Error("不得执行作者模块");');
  const dts = await put("input.d.ts", source);
  const generated = declarations({ file: ts, export: "GenerateInput" });
  assert.deepEqual(declarations({ file: dts, export: "GenerateInput" }), generated);
  assert.deepEqual(generated.callbacks, callbacks);
  assert.throws(() => declarations({ file: ts, export: "Unsupported" }), /Unsupported\/media\/size.*bigint/);
  assert.match(generated.help, /upload.*source: string.*Promise<string>.*上传素材/);

  const { registry, tasks } = caller(generated);
  function check(upload: Json) {
    preflight(tasks("ok", upload), registry);
  }

  assert.throws(() => preflight(tasks("ok", strict, "ordinary"), registry), /upload.*strict.*schema/);
  assert.throws(() => preflight(tasks(42, strict), registry), /image.*schema/);
  assert.throws(() => check({}), /upload.*单键/);
  assert.throws(() => check({ $strict: "ok" }), /upload.*占位/);
  assert.throws(() => check({ $missing: {} }), /upload.*未绑定/);
  check(strict);
});

function caller(declaration: Pick<Binding, "callbacks" | "schema" | "slots"> = { callbacks }) {
  const uploads: Json[] = [];
  const shared: Json[] = [];
  let permitted = false;
  function upload(value: Json) {
    uploads.push(value);
    return value === "ok" ? "url" : "other";
  }
  upload.checkPermission = () => {
    if (!permitted) throw new Error("未获上传授权");
  };
  const registry = new Map<string, Binding>([
    ["generate", { version: "1", ...declaration, plugin: { default(input, ctx) {
      assert(object(input));
      if (input.image === "skip") return "unused";
      ctx.checkPermission(input.upload);
      return ctx.call(input.upload, input.image === "wrong" ? 42 : input.image);
    } } }],
    ["ordinary", { version: "1", slots: ["/upload"], plugin: { default: () => null } }],
    ["inspect", { version: "1", callbacks: { "/upload": { schema: text, resultSchema: { type: "object" } } },
      plugin: { default(input, ctx) {
        assert(object(input));
        return ctx.call(input.upload, input.image);
      } },
    }],
    ["strict", {
      version: "1", schema: { type: "string", minLength: 2 }, resultSchema: { const: "url" },
      plugin: { default: upload },
    }],
    ["loose", { version: "1", plugin: {
      key: () => "same",
      default(value) { shared.push(value); return {}; },
    } }],
  ]);
  const runtime = createRuntime(registry);
  function tasks(image: Json, upload: Json, action = "generate") {
    return expand({ run: { ["$" + action]: { image, upload } } }, registry);
  }
  return { registry, tasks, runtime, uploads, shared, permit() { permitted = true; } };
}

test("未取用或未获授权的回调不能外发；授权后按实际输入和目标契约校验", async () => {
  const { tasks, runtime, uploads, permit } = caller();
  assert.equal((await runtime.run(tasks("skip", strict), "skip"))[0].result, "unused");
  await assert.rejects(runtime.run(tasks("ok", strict), "denied"), /未获上传授权/);
  assert.deepEqual(uploads, []);
  permit();
  assert.equal((await runtime.run(tasks("ok", strict), "valid"))[0].result, "url");
  assert.deepEqual(uploads, ["ok"]);

  await assert.rejects(runtime.run(tasks("x", strict), "target-input"), /upload.*strict.*schema/);
  await assert.rejects(runtime.run(tasks("bad", strict), "target-result"), /upload.*strict.*resultSchema/);
  assert.deepEqual(uploads, ["ok", "bad"]);
});

test("同键回调只执行一次，各调用方分别检查实参与共享结果", async () => {
  const { tasks, runtime, shared } = caller();
  await assert.rejects(runtime.run(tasks("wrong", loose), "caller-input"), /upload.*回调输入/);
  assert.deepEqual(shared, []);
  await assert.rejects(runtime.run(tasks("first", loose), "first"), /upload.*回调返回/);
  // 同一个目标返回的对象对另一个调用方合法，不能共享上一次的拒收结论。
  assert.deepEqual((await runtime.run(tasks("inspect", loose, "inspect"), "inspect"))[0].result, {});
  await assert.rejects(runtime.run(tasks("reuse", loose), "reuse"), /upload.*回调返回/);
  assert.deepEqual(shared, ["first"], "同键结果只执行一次，每次返回都由调用方校验");
});

test("数组通配回调与精确不透明字段可并存；对象的星号只匹配同名键", () => {
  const raw = { $ref: "#/defs/private" };
  const choose = { $merge: [loose, strict] };
  const [batch] = expand({
    run: { $batch: { rows: [{ upload: choose, raw }], "by/name": { "0": choose, "*": choose } } },
  }, new Map([["batch", {
    callbacks: { "/rows/*/upload": callbacks["/upload"] }, opaque: ["/rows/0/raw"], slots: ["/by~1name/*"],
  }]]));
  assert.deepEqual(batch.input, {
    rows: [{ upload: strict, raw }], "by/name": { "0": { ...loose, ...strict }, "*": strict },
  });
});
