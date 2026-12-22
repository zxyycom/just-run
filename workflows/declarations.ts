// 在 Just Run 仓根目录运行：node workflows/declarations.ts
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtempDisposable, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import declarations from "../plugins/declarations/index.ts";
import { preflight } from "../src/bindings.ts";
import { object, type Binding, type Json } from "../src/model.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";

const text = { type: "string" };
const callbacks = { "/upload": { schema: text, resultSchema: text } };

async function build() {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-declarations-"));
  const source = `
    export interface GenerateInput {
      image: string
      /** 上传素材并返回地址。 */
      upload: (source: string) => Promise<string>
    }
    export interface Unsupported { media: { size: bigint } }
  `;
  const ts = join(dir.path, "input.ts");
  const dts = join(dir.path, "input.d.ts");
  await writeFile(ts, source + 'throw new Error("不得执行作者模块");');
  await writeFile(dts, source);
  const generated = declarations({ file: ts, export: "GenerateInput" });
  assert.deepEqual(declarations({ file: dts, export: "GenerateInput" }), generated);
  assert.deepEqual(generated.callbacks, callbacks);
  assert.throws(() => declarations({ file: ts, export: "Unsupported" }), /Unsupported\/media\/size.*bigint/);
  return generated;
}

const generated = await build();
assert.match(generated.help, /upload.*source: string.*Promise<string>.*上传素材/);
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
  ["generate", { version: "1", ...generated, plugin: { default(input, ctx) {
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
const strict = { $strict: {} };
const loose = { $loose: {} };
function tasks(image: Json, upload: Json, action = "generate") {
  return expand({ run: { ["$" + action]: { image, upload } } }, registry);
}
function check(upload: Json) {
  preflight(tasks("ok", upload), registry);
}

assert.throws(() => preflight(tasks("ok", strict, "ordinary"), registry), /upload.*strict.*schema/);
assert.throws(() => preflight(tasks(42, strict), registry), /image.*schema/);
assert.throws(() => check({}), /upload.*单键/);
assert.throws(() => check({ $strict: "ok" }), /upload.*占位/);
assert.throws(() => check({ $missing: {} }), /upload.*未绑定/);
check(strict);
assert.equal((await runtime.run(tasks("skip", strict), "skip"))[0].result, "unused");
await assert.rejects(runtime.run(tasks("ok", strict), "denied"), /未获上传授权/);
assert.deepEqual(uploads, []);
permitted = true;
assert.equal((await runtime.run(tasks("ok", strict), "valid"))[0].result, "url");
assert.deepEqual(uploads, ["ok"]);

await assert.rejects(runtime.run(tasks("x", strict), "target-input"), /upload.*strict.*schema/);
await assert.rejects(runtime.run(tasks("bad", strict), "target-result"), /upload.*strict.*resultSchema/);
assert.deepEqual(uploads, ["ok", "bad"]);
await assert.rejects(runtime.run(tasks("wrong", loose), "caller-input"), /upload.*回调输入/);
assert.deepEqual(shared, []);
await assert.rejects(runtime.run(tasks("first", loose), "first"), /upload.*回调返回/);
// 同一个目标返回的对象对另一个调用方合法，不能共享上一次的拒收结论。
assert.deepEqual((await runtime.run(tasks("inspect", loose, "inspect"), "inspect"))[0].result, {});
await assert.rejects(runtime.run(tasks("reuse", loose), "reuse"), /upload.*回调返回/);
assert.deepEqual(shared, ["first"], "同键结果只执行一次，每次返回都由调用方校验");

// 下标 0 同时命中通配回调和精确的不透明字段；对象的 * 只匹配同名键。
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
console.log("声明生成、静态帮助、占位预检、惰性求值、双方校验与同键复用通过");

// 从子目录启动构建，安装后只保留运行制品，声明源和编译器均不参与发现与执行。
await using sandbox = await mkdtempDisposable(join(tmpdir(), "jr declaration release-"));
const app = join(sandbox.path, "consumer");
const author = join(sandbox.path, "author");
const sub = join(author, "sub");
const cli = join(import.meta.dirname, "../src/cli.ts");
const env = { ...process.env, JR_INVOKED_AS: "global-jr", JR_HOME: join(sandbox.path, "home") };
async function invoke(cwd: string, ...args: string[]) {
  const result = await promisify(execFile)(process.execPath, [cli, ...args], { cwd, env, windowsHide: true });
  return JSON.parse(result.stdout);
}
await mkdir(app);
await mkdir(sub, { recursive: true });
await writeFile(join(author, "input.d.ts"), "export interface Input { upload: (source: string) => Promise<string> }");
await writeFile(join(author, "entry.mjs"), 'export default (input, ctx) => ctx.call(input.upload, "sample");');
await writeFile(join(author, "jr.yaml"), `name: media
version: 1.0.0
description: 通过指定回调上传
exports:
  actions:
    send: {module: ./entry.mjs, declaration: {file: ./input.d.ts, export: Input}}
`);
await invoke(sub, "build");
await invoke(sub, "publish");
await writeFile(join(app, "jr.yaml"), "plugins: {media: ../author/feed/jr.yaml, store: ./store.mjs}");
await writeFile(join(app, "store.mjs"), 'export default input => "stored:" + input;');
await invoke(app, "install", "--project", ".");
await rename(author, join(sandbox.path, "offline"));
const info = await invoke(app, "plugin", "info", "media.send", "--project", ".");
assert.deepEqual(info.callbacks, callbacks);
assert.match(info.help, /upload.*source: string.*Promise<string>/);
await writeFile(join(app, "request.yaml"), "run: {$media.send: {upload: {$store: {}}}}");
assert.deepEqual(await invoke(app, "run", "request.yaml"), [{ id: "default", result: "stored:sample" }]);
console.log("子目录构建、发行声明、安装后离线帮助和实际回调通过");
