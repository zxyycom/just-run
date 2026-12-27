import assert from "node:assert/strict";
import { deps, exec, inspect, remove, search, show } from "@just-run/manager";

assert.equal((await deps({ in: ".", alias: "book" })).name, "notes");
assert.deepEqual((await inspect({ in: "." })).plugins, { book: "./book.yaml" });
const book = { in: ".", from: "book" };
assert.deepEqual((await show(book)).map(item => item.name), ["size", "broken", "count", "repeat"]);
assert.deepEqual((await search({ ...book, kind: "action" })).map(item => item.name), ["size", "broken"]);
await assert.rejects(show({ ...book, name: "broken" }), /missing\.json/);
const info = await show({ in: ".", from: "book", name: "count" });
assert.equal(info.kind, "cli");
assert.equal(info.name, "count");
assert.equal((await show({ in: ".", from: "book", name: "size" })).name, "book.size");
const script = await exec({ in: ".", from: "book", command: "repeat", args: ["two words"] });
assert.deepEqual(script, { stdout: "", stderr: "", exitCode: 23 });
const missing = await exec({ in: ".", from: "book", command: "count", args: ["notes"] });
assert.equal(missing.exitCode, 1);
assert.match(missing.stderr, /@just-run\/local/);
await assert.rejects(remove({ in: ".", target: "book" }), /@just-run\/install/);
