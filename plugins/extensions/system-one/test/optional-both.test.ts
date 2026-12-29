import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { readFile } from "node:fs/promises";
import { loadActions } from "../../../local/requests.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { commands } from "./cli.ts";
import { offline } from "./offline.ts";
import parseYaml from "../../../dsl/yaml.ts";

function without(t: TestContext, ...packages: string[]) {
  const loads: string[] = [];
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (packages.some(pkg => name === pkg || name.startsWith(pkg + "/"))) {
        loads.push(name);
        throw Object.assign(new Error("missing optional: " + name), { code: "ERR_MODULE_NOT_FOUND" });
      }
      return next(name, context);
    },
  });
  t.after(() => {
    hooks.deregister();
    assert.deepEqual(loads, []);
  });
}

// 先按消费项目的实际入口定向加载，不能借用下方全表装配时已加载的设置模块。
test("没有 Settings 和 Metrics 也能用上游文字检查签收题，或用挂载的命令检查文件", async t => {
  await offline(t);
  without(t, "@just-run/settings", "@just-run/metrics");
  const manifest = join(import.meta.dirname, "../examples/review/jr.yaml");
  const { registry } = await loadActions(manifest, { target: "delivery" });
  const tasks = expand({ run: { $delivery: "包裹已送达。" } }, registry);
  const [row] = await createRuntime(registry).run(tasks, "delivery");
  assert.partialDeepStrictEqual(row.result, { mode: "check", questions: ["arrived", "evidence"] });

  const { query } = await commands(manifest, "review", "judge");
  assert.equal((await query(join(import.meta.dirname, "../examples/single.yaml"))).mode, "check");
});

test("没有 Magpie 和 Metrics 时，随包组合以合成通道完成一次请求", async t => {
  await offline(t);
  process.env.SYSTEM_ONE_METRICS_DB = "";
  without(t, "@just-run/magpie", "@just-run/metrics");
  const root = join(import.meta.dirname, "../examples/offline");
  const { registry } = await loadActions(join(root, "jr.yaml"));
  const request = parseYaml(await readFile(join(root, "request.yaml"), "utf8"));
  const tasks = expand(request, registry);
  const [row] = await createRuntime(registry).run(tasks, "offline");
  assert.partialDeepStrictEqual(row.result, { via: "$offline", answers: { arrived: { type: "boolean", probability: 1 } } });
});
