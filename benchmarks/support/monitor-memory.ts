// 实验装配：一个托管动作更新最近值；读者只能从自己的只读绑定取副本。
import assert from "node:assert/strict";
import { createMemoryData } from "../../plugins/runtime/data.ts";
import { createRuntime, type Context, type Json } from "../../plugins/runtime/runtime.ts";
import { collect, type Settings } from "../../plugins/extensions/system-monitor/collect.ts";
import { object } from "../../plugins/contracts/model.ts";

const data = createMemoryData();
const producer = data.bind(["create", "write"]);
const writer = createRuntime({ plugins: producer.plugins });
const consumer = data.bind(["read"]);
const reader = createRuntime({ plugins: consumer.plugins });
export const read = () => reader.call("read", {});
export let revision = -1;

export default function capture(input: Settings, ctx: Context) {
  let version: Json = null;
  return collect(input, ctx.signal, {
    async append(row) {
      if (row.stream !== "host") return;
      const value = { atMs: row.atMs, ...row.values };
      version = object(version)
        ? await writer.call("write", { ...version, value })
        : await writer.call("create", { value });
      assert(object(version) && typeof version.revision === "number");
      revision = version.revision;
    },
  });
}

export async function verifyReader() {
  const snapshot = await read();
  assert(object(snapshot));
  await assert.rejects(reader.call("write", snapshot), /write/);
  const owner = data.bind(["acquire", "release"]);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => owner.close());
  const jr = createRuntime({ plugins: owner.plugins });
  cleanup.defer(() => jr.close());
  const ref = await jr.call("acquire", {});
  assert.equal(typeof owner.view(ref).get("atMs"), "number");
  assert.throws(() => consumer.view(ref), /不属于当前绑定/);
  assert.equal(await jr.call("release", ref), true);
}

export async function close() {
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => data.close());
  cleanup.defer(() => writer.close());
  cleanup.defer(() => reader.close());
}
