import assert from "node:assert/strict";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { compile } from "@just-run/build/compile";
import { readDocument } from "@just-run/dsl/document";
import { projectWorkspace } from "../support/workspace.ts";

test("超过 1 MiB 的 Bun 报告可核对输入和导出，按请求读入同一文件仍超限", async t => {
  const { path, file, put } = await projectWorkspace(t);
  // 导出名会原样进入报告，不依赖目录深度或仓库的模块数量。
  const alias = "x".repeat(1024 * 1024);
  const child = await put("value.ts", "export const value = 42;");
  const entry = await put("entry.ts", `export { value as ${alias} } from "./value.ts";`);
  const target = file("out.mjs");
  const report = await compile(path, entry, target, entry, "builder");
  assert(report.exports.includes(alias));
  assert.deepEqual(new Set(report.inputs.map(input => resolve(path, input))), new Set([entry, child]));
  const metafile = target + ".json";
  assert((await stat(metafile)).size > 1024 * 1024);
  await assert.rejects(readDocument(metafile), /out\.mjs\.json.*1 MiB/);
});
