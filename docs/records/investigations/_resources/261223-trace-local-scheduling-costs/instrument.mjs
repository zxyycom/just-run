import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// 每个探针单独启动，在导入被测模块前给源码的内存副本插入计数。
export function instrument(patches, counts) {
  const sources = new Map();
  for (const [file, edits] of Object.entries(patches)) {
    const url = new URL("../../../../../" + file, import.meta.url);
    let source = readFileSync(url, "utf8");
    for (const [before, after] of edits) {
      assert.equal(source.split(before).length, 2, `${file} 插桩位置不唯一或已变动：${before}`);
      source = source.replace(before, () => after);
    }
    sources.set(url.href, source);
  }
  globalThis.probe = counts;
  registerHooks({
    load(url, context, next) {
      if (!sources.has(url)) return next(url, context);
      return { format: "module-typescript", source: sources.get(url), shortCircuit: true };
    },
  });
}
