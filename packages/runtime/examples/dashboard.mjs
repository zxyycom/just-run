// 合成采集器、统计和界面只共享表，不共享各自取得的视图。
import assert from "node:assert/strict";
import { createRuntime } from "@just-run/runtime";
import { createLifecycle } from "@just-run/runtime/lifecycle";
import { createMemoryData } from "@just-run/runtime/data";
import { createHandoff } from "@just-run/runtime/handoff";

const scope = "lab";
const app = createLifecycle({
  table: {
    create: () => createMemoryData({ schema: {
      type: "object", required: ["a", "b"], additionalProperties: { type: "integer" },
    } }),
    stop: table => table.close(),
  },
  sensor: {
    scope: "use", dependsOn: ["table"],
    create({ get, defer }) {
      const writer = get("table").bind(["create", "update", "write"]);
      defer(() => writer.close());
      return createRuntime({ plugins: writer.plugins });
    },
    stop: jr => jr.close(),
  },
  stats: {
    dependsOn: ["table"],
    create({ get, defer }) {
      const reader = get("table").bind(["acquire", "release"]);
      defer(() => reader.close());
      const source = createHandoff({ ...reader, scope, offer: ["borrow"] },
        { scope, accept: ["borrow"], consistency: "fixed" });
      defer(() => source.close());
      return version => source.use(row => row.get("a") + row.get("b"), version);
    },
  },
  display: {
    scope: "use", dependsOn: ["table"],
    create({ get, defer }) {
      const reader = get("table").bind(["read", "describe"]);
      defer(() => reader.close());
      return createHandoff({ ...reader, scope, offer: ["value", "delta"] },
        { scope, accept: ["value", "delta"], consistency: "changes", resync: true });
    },
    stop: source => source.close(),
  },
});

const render = row => [row.update, row.get("a"), row.get("b")];
try {
  const first = await app.acquire("sensor", { holder: "collector" });
  let version = await first.value.call("create", { value: { a: 1, b: 2 } });
  const stats = await app.acquire("stats", { holder: "report" });
  const panel = await app.acquire("display", { holder: "left" });
  assert.deepEqual(await panel.value.use(render), ["initial", 1, 2]);
  for (let a = 2; a <= 5; a++) {
    version = await first.value.call("update", { ...version, patch: { a } });
    assert.deepEqual(await panel.value.use(render), ["patch", a, 2]);
    assert.equal(await stats.value(version), a + 2);
  }
  await first.release();
  await assert.rejects(first.value.call("update", { ...version, patch: { a: 6 } }), /已关闭/);
  const next = await app.acquire("sensor", { holder: "collector" });
  await assert.rejects(next.value.call("update", { ...version, patch: { b: "bad" } }), /schema/);
  assert.deepEqual(await panel.value.use(render), ["unchanged", 5, 2]);
  version = await next.value.call("write", { ...version, value: { a: 7, b: 3 } });
  assert.deepEqual(await panel.value.use(render), ["resync", 7, 3]);
  await panel.release();
  await assert.rejects(panel.value.use(render), /已关闭/);
  assert.equal(await stats.value(version), 10);
  const reopened = await app.acquire("display", { holder: "right" });
  assert.deepEqual(await reopened.value.use(render), ["initial", 7, 3]);
} finally {
  await app.close();
}
assert(app.inspect().every(binding => !binding.instances.length));
console.log("ok");
