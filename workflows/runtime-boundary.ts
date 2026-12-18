// node workflows/runtime-boundary.ts
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openProject } from "../packages/runtime/project.ts";
import { invokeProject } from "../src/environment.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-boundary-"));
const file = (name: string) => join(lab.path, name);
process.env.JR_HOME = file("home");

await test("无 exports 的中间项目可单独挂载片段，也能从同一依赖同时转导别的命令", async () => {
  await writeFile(file("app.yaml"), `plugins: {lib: ./lib.yaml}
exports:
  cli:
    one: lib#/defs/part
    both: {commands: {first: lib#/defs/part, second: lib#cli/book.other}}
`);
  await writeFile(file("lib.yaml"), `plugins: {book: ./book.yaml, unused: ./missing.yaml}
defs: {part: book#cli/show}
`);
  await writeFile(file("book.yaml"), `exports: {cli: {show: {call: ./book.mjs#show}, other: {call: ./book.mjs#other}}}`);
  await writeFile(file("book.mjs"), 'export const show = () => "A", other = () => "B";');
  const run = async (...args: string[]) => {
    const result = await invokeProject(args, file("app.yaml"));
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  };
  assert.equal(await run("one"), "A");
  assert.equal(await run("both", "first"), "A");
  assert.equal(await run("both", "second"), "B");
});

await test("不同入口抛出同一错误对象时，首次加载都不能自动重放初始化", async () => {
  await writeFile(file("shared.mjs"), 'export const reason = new Error("not ready");');
  for (const name of ["a", "b"]) {
    const manifest = file(name + ".yaml");
    await writeFile(manifest, `plugins: {read: ./${name}.mjs}`);
    await writeFile(file(name + ".mjs"), `import { appendFileSync } from "node:fs";
      import { reason } from "./shared.mjs";
      appendFileSync(new URL("attempts", import.meta.url), "${name}");
      throw reason;`);
    const project = await openProject(manifest);
    try {
      await assert.rejects(project.call("read", null), { stage: "load", status: "failed" });
    } finally {
      await project.close();
    }
  }
  assert.equal(await readFile(file("attempts"), "utf8"), "ab");
});
