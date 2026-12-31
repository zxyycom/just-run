import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { loadActions } from "../../../local/requests.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { commands } from "./cli.ts";
import { offline } from "./offline.ts";

// 在独立测试进程首次加载插件前屏蔽可选包，避免其他统计用例的模块缓存掩盖硬依赖。
test("未安装 Metrics 仍能检查和发送；按需写库失败只提示，不补发", async t => {
  const { dir } = await offline(t);
  let loads = 0;
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      if (name !== "@just-run/metrics") return next(name, ctx);
      loads++;
      throw new Error("missing-optional-library");
    },
  });
  t.after(() => hooks.deregister());
  const root = join(import.meta.dirname, "..");
  const { query } = await commands(join(root, "jr.yaml"), "system-one");
  assert.equal((await query(join(root, "examples/single.yaml"))).mode, "check");
  assert.equal((await query("metrics")).enabled, true);
  assert.equal(loads, 0);

  const { registry } = await loadActions(join(root, "examples/offline/jr.yaml"));
  const send = t.mock.fn(() => ({ answers: { arrived: { type: "boolean", probability: 1 } } }));
  registry.set("send", { version: "local", plugin: { default: send } });
  const input = { ...await query("examples", "boolean"), via: { $send: {} } };
  const tasks = expand({ run: { "$system-one": input } }, registry);
  const runtime = createRuntime(registry);
  const warn = t.mock.method(console, "error", () => {});
  process.env.SYSTEM_ONE_METRICS_DB = "";
  await runtime.run(tasks, "default");
  assert.equal(loads, 0);
  assert.equal(warn.mock.callCount(), 0);

  const file = join(dir, "optional.sqlite");
  process.env.SYSTEM_ONE_METRICS_DB = file;
  const attemptId = randomUUID();
  const tagged = expand({ run: { "$system-one": { ...input, attemptId, details: true } } }, registry);
  const [row] = await runtime.run(tagged, "configured");
  assert.partialDeepStrictEqual(row.result, { attemptId, answers: { arrived: { probability: 1 } } });
  assert.equal(loads, 1);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 2);
  assert.equal(existsSync(file), false);
});
