import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// 首次导入就隔离 JR 依赖，不能靠之前已加载的命令或动作完成检查。
test("Node 只用 /inspect 就能检查文字和未落盘的附件，拒绝无效请求", async t => {
  const blocked: string[] = [];
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name.startsWith("@just-run/") && name !== "@just-run/system-one/inspect") {
        blocked.push(name);
        throw new Error("离线检查不提供 " + name);
      }
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { inspect } = await import("@just-run/system-one/inspect");
  const request = {
    format: "vercel", model: "google/gemini-decision-2",
    input: "包裹已送达。", questions: { arrived: { boolean: "已送达吗？" } },
  };
  const checked = inspect(request);
  assert.partialDeepStrictEqual(checked, { mode: "check", questions: ["arrived"], capability: "registered" });
  assert.ok(checked.requestBytes && checked.requestBytes > 0);
  assert.equal(inspect({ ...request, input: [{ file: "missing.png" }] }).requestBytes, null);
  assert.throws(() => inspect({ ...request, input: [{ file: "../missing.png" }] }), /越出素材目录/);
  assert.throws(() => inspect({ ...request, input: { $read: {} } }), /input/);
  assert.deepEqual(blocked, []);
});
