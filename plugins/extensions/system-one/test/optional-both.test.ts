import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { loadProject } from "../../../project/loader.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { offline } from "./offline.ts";
import parseYaml from "../../../dsl/yaml.ts";

test("两包均缺失时，随包组合以合成通道完成一次请求", async t => {
  await offline(t);
  process.env.SYSTEM_ONE_METRICS_DB = "";
  const loads: string[] = [];
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (["@just-run/magpie", "@just-run/metrics"].some(pkg => name === pkg || name.startsWith(pkg + "/"))) {
        loads.push(name);
        throw Object.assign(new Error("missing optional: " + name), { code: "ERR_MODULE_NOT_FOUND" });
      }
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const root = join(import.meta.dirname, "../examples/offline");
  const { registry } = await loadProject(join(root, "jr.yaml"));
  const request = parseYaml(await readFile(join(root, "request.yaml"), "utf8"));
  const tasks = expand(request, registry);
  const [row] = await createRuntime(registry).run(tasks, "offline");
  assert.partialDeepStrictEqual(row.result, { via: "$offline", answers: { arrived: { type: "boolean", probability: 1 } } });
  assert.deepEqual(loads, []);
});
