import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { after, test } from "node:test";
import { Ajv } from "ajv";
import { loadProject } from "../../../src/project.ts";
import { expand } from "../../../src/request.ts";
import { createRuntime } from "../../../src/runtime.ts";
import { commands } from "./cli.ts";
import { offline } from "./offline.ts";

// 本文件由 node --test 单独加载。先屏蔽整个包，再通过同一份清单加载 CLI 和动作。
let attempts = 0;
const hooks = registerHooks({
  resolve(name, ctx, next) {
    if (name !== "@just-run/magpie" && !name.startsWith("@just-run/magpie/")) return next(name, ctx);
    attempts++;
    throw Object.assign(new Error(name), { code: "ERR_MODULE_NOT_FOUND" });
  },
});
after(() => hooks.deregister());
const manifest = join(import.meta.dirname, "..", "jr.yaml");
// 合成别名符合 Magpie 格式，拒绝原因应是缺少依赖而非格式错误。
const account = "acct-0123456789abcdef01234567";

test("未安装 Magpie 仍能查询、检查无账户的单次请求，并经自定义通道发送一次", async t => {
  const { dir } = await offline(t);
  const { query } = await commands(manifest, "system-one");
  const sample = await query("examples", "boolean");
  assert.partialDeepStrictEqual(await query("models"), { models: [{ model: sample.model }] });
  const file = join(dir, "single.json");
  await writeFile(file, JSON.stringify(sample));
  assert.partialDeepStrictEqual(await query("match", file), { matches: [{ model: sample.model, current: true }] });
  assert.equal((await query(file)).mode, "check");
  assert.equal((await query("check-media", file)).mode, "check");

  process.env.SYSTEM_ONE_METRICS_DB = "";
  const { registry } = await loadProject(manifest);
  const answers = { arrived: { type: "boolean", probability: 1 } };
  const send = t.mock.fn(() => ({ answers }));
  registry.set("send", { version: "local", plugin: { default: send } });
  const input = { ...sample, account: "demo", via: { $send: {} } };
  const tasks = expand({ run: { "$system-one": input } }, registry);
  const [row] = await createRuntime(registry).run(tasks, "custom");
  assert.partialDeepStrictEqual(row.result, { via: "$send", answers });
  assert.equal(send.mock.callCount(), 1);
  assert.equal(attempts, 0, "不含账户的离线入口和自定义通道不应尝试加载 Magpie");

  const validate = new Ajv().compile(await query("schema"));
  assert.ok(validate(sample));
  assert.equal(validate({ ...sample, account }), false);
});

test("未安装 Magpie 时，刷新、单次发送和显式账户检查均须指出缺少的依赖", async t => {
  const { dir } = await offline(t);
  const { invoke } = await commands(manifest, "system-one");
  const file = join(dir, "single.json");
  const sample = {
    format: "vercel", model: "google/gemini-decision-2",
    input: "已送达。", questions: { arrived: { boolean: "包裹送达了吗？" } },
  };
  async function unavailable(...args: string[]) {
    const result = await invoke(...args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.match(result.stderr, /magpie/i);
    assert.match(result.stderr, /安装|依赖|缺少|install/i);
  }
  await writeFile(file, JSON.stringify(sample));
  await unavailable("models", "--refresh");
  await unavailable("run", file);

  await writeFile(file, JSON.stringify({ ...sample, account }));
  await unavailable(file);
  await unavailable("check-media", file);
});

test("Magpie 入口可解析但内部模块缺失时，schema 不降级为未安装", async t => {
  await offline(t);
  const broken = registerHooks({
    resolve(name, ctx, next) {
      if (name !== "@just-run/magpie/native") return next(name, ctx);
      return { shortCircuit: true, url: "data:text/javascript,import '@just-run/magpie/missing-internal'" };
    },
  });
  t.after(() => broken.deregister());
  const { invoke } = await commands(manifest, "system-one");
  const result = await invoke("schema");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /missing-internal/);
});
