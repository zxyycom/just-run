import assert from "node:assert/strict";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

// 先单独消费 bind。读声明本身就需要动作模型和槽位，不能提前填充模块缓存。
const fromActions = createRequire(import.meta.resolve("@just-run/actions/bind"));
const excluded = ["@just-run/contracts", "@just-run/contracts/slots", "@just-run/schema", "@just-run/dsl"]
  .map(name => pathToFileURL(fromActions.resolve(name)).href);
const loaded = [];
const hooks = registerHooks({ load(url, context, next) {
  if (excluded.includes(url)) loaded.push(url);
  return next(url, context);
} });
try {
  const { bindModule } = await import("@just-run/actions/bind");
  const count = () => 5;
  const api = {
    default() {}, key() {}, resume() {}, cancel() {},
    get count() {
      // 校验之后再取一次就会交付另一个值。
      Object.defineProperty(this, "count", { value: null });
      return count;
    },
  };
  const bind = member => bindModule(api, { path: "./example.mjs", member }, "test", { version: "local" });
  const { plugin } = bind();
  for (const name of ["default", "key", "resume", "cancel"]) assert.equal(plugin[name], api[name]);
  const named = bind("count").plugin;
  assert.equal(named.default, count);
  for (const name of ["key", "resume", "cancel"]) assert.equal(named[name], undefined);
  assert.throws(() => bind("toString"), /test.*example\.mjs.*未导出函数 toString/);
  assert.deepEqual(loaded, []);
} finally {
  hooks.deregister();
}

const { readActions, findAction } = await import("@just-run/actions/read");
const file = "../notes/jr.yaml";
const declarations = await readActions(file);
assert.deepEqual(Object.keys(declarations.actions).sort(), ["bracket", "count", "transform", "upper"]);
const count = findAction(declarations, "count");
assert.equal(count.module, "./text.mjs#count");
assert.equal(count.version, "1.0.0");
assert.equal(count.schema.properties.text.minLength, 1);
assert.deepEqual(count.spec.examples[1], { text: "  Notes  " });
assert.equal(findAction(declarations, "missing"), undefined);
await assert.rejects(async () => (await import("@just-run/actions")).callAction(file, "count", { text: "ok" }),
  /@just-run\/execution/);
