// 从 JR 根目录用 node --import 加载。每个宿主保存点与基线编码器独立从头生成的快照比较。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import { instrument } from "../../../docs/records/investigations/_resources/261223-trace-local-scheduling-costs/instrument.mjs";

const url = pathToFileURL("src/store-snapshot.ts").href + "?baseline";
registerHooks({
  load(target, context, next) {
    if (target !== url) return next(target, context);
    const source = execFileSync("git", ["show", "3057d70:src/store-snapshot.ts"], { encoding: "utf8" });
    return { format: "module-typescript", source, shortCircuit: true };
  },
});
const { prepareSnapshot } = await import(url);
let comparisons = 0, confirmations = 0;
instrument({
  "src/host.ts": [
    ["previous = snapshot;", "globalThis.probe.compare(data, snapshot); previous = snapshot;"],
    ["notify(kind);", "globalThis.probe.confirm(data.calls, confirmed); notify(kind);"],
  ],
}, {
  compare(data, snapshot) {
    const expected = prepareSnapshot(data);
    assert.deepEqual(snapshot.rows, expected.rows);
    assert.equal(snapshot.checksum, expected.checksum);
    assert.equal(snapshot.admissionVersion, expected.admissionVersion);
    comparisons++;
  },
  confirm(calls, confirmed) {
    const positions = calls.flatMap(({ positions, state, report }) =>
      Object.keys(positions).map(at => [at, { ...state, report }]));
    assert.deepEqual([...confirmed], positions);
    confirmations++;
  },
});
process.on("exit", () => {
  if (comparisons) console.log("compared snapshots:", comparisons);
  if (confirmations) console.log("compared indexes:", confirmations);
});
