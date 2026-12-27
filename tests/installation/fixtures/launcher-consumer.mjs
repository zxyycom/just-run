import assert from "node:assert/strict";
import { deps, exec, invoke, remove } from "@just-run/manager";
import { runEnvironment } from "@just-run/launcher";

const result = { stdout: "5\n", stderr: "", exitCode: 0 };
assert.deepEqual(await exec({ in: ".", from: "book", command: "count", args: ["notes"] }), result);
assert.deepEqual(await invoke({ args: ["total", "notes"] }), result);
assert.deepEqual(await runEnvironment(["total", "notes"], "nearest", assert.fail), result);
assert.deepEqual(await runEnvironment(["audit"], "nearest", assert.fail), result);
assert.deepEqual(await exec({ in: ".", from: "config", command: "settings", args: ["list"] }),
  { stdout: "[]\n", stderr: "", exitCode: 0 });
await remove({ in: "other", target: "book" });
assert.deepEqual(await deps({ in: "other" }), []);
