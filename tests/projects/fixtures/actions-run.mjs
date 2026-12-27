import assert from "node:assert/strict";
import { callAction } from "@just-run/actions";

const file = "../notes/jr.yaml";
const text = "  Notes  ";
assert.equal(await callAction(file, "count", { text }), 5);
assert.equal((await import("../notes/text.mjs")).count({ text: "" }), 0);
await assert.rejects(callAction(file, "count", { text: "" }), /#\/text.*schema/);
const transform = via => callAction(file, "transform", { text, via });
assert.equal(await transform({ $upper: {} }), "NOTES");
assert.equal(await transform({ $bracket: {} }), "(Notes)");
await assert.rejects(transform({ $upper: "no" }), /via.*空对象/);
await assert.rejects(transform({ $missing: {} }), /missing.*未绑定/);
