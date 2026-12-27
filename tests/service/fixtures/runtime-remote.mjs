import assert from "node:assert/strict";
import { connectService, ServiceError } from "@just-run/runtime/remote";
import { connectService as combined } from "@just-run/runtime/service";

const connect = process.argv[2];
await assert.rejects(connectService({ instance: "desk" }), /connect/);
await using clients = new AsyncDisposableStack();
const client = await connectService({ connect });
clients.defer(() => client.close());
const other = await combined(connect);
clients.defer(() => other.close());

assert.equal(client.instance, "desk");
assert.equal(await client.call("count", "hello", { id: "ok" }), 5);
await assert.rejects(client.call("count", "hello", { id: "changed" }),
  { id: "changed", stage: "wait", status: "interrupted", message: /执行身份/ });
await assert.rejects(client.submit("count", "hello", { id: "lost" }), error =>
  error instanceof ServiceError && error.id === "lost" && error.stage === "submit" && error.status === "unknown");
const receipt = await other.query("lost");
assert.equal(receipt.submissionId, "accepted-lost");
assert.equal(receipt.items[0].executionId, "original");
await assert.rejects(client.submit("count", { from: { $file: "private" } }, { id: "denied" }),
  { id: "denied", stage: "submit", status: "rejected", message: /授权/ });
