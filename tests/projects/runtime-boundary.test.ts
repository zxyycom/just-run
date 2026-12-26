import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { openActions } from "../../plugins/runtime/actions.ts";
import { invokeCommand } from "../../plugins/manager/dispatch.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("中间项目的源码片段可单独挂载，也能与同一依赖的显式转导并用", async t => {
  const { file, put } = await projectWorkspace(t);
  const app = (name: string) => put("app.yaml", {
    plugins: { lib: "./lib.yaml" },
    exports: { cli: {
      one: "lib#/defs/part",
      both: { commands: { first: "lib#/defs/part", second: "lib#cli/" + name } },
    } },
  });
  const lib = { plugins: { book: "./book.yaml", unused: "./missing.yaml" }, defs: { part: "book#cli/show" } };
  await put("lib.yaml", lib);
  await put("book.yaml", { exports: { cli: { show: { call: "./book.mjs#show" }, other: { call: "./book.mjs#other" } } } });
  await put("book.mjs", 'export const show = () => "A", other = () => "B";');
  const run = async (...args: string[]) => {
    const result = await invokeCommand(args, file("app.yaml"));
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  };
  await app("book.other");
  assert.equal(await run("one"), "A");
  await assert.rejects(invokeCommand(["both", "second"], file("app.yaml")), /找不到命令.*lib#cli\/book\.other/);
  await put("lib.yaml", { ...lib, exports: { cli: { forward: "book#cli/other" } } });
  await app("forward");
  assert.equal(await run("both", "first"), "A");
  assert.equal(await run("both", "second"), "B");
});

test("不同入口抛出同一错误对象时，首次加载都不能自动重放初始化", async t => {
  const { file } = await projectWorkspace(t);
  await writeFile(file("shared.mjs"), 'export const reason = new Error("not ready");');
  for (const name of ["a", "b"]) {
    const manifest = file(name + ".yaml");
    await writeFile(manifest, `plugins: {read: ./${name}.mjs}`);
    await writeFile(file(name + ".mjs"), `import { appendFileSync } from "node:fs";
      import { reason } from "./shared.mjs";
      appendFileSync(new URL("attempts", import.meta.url), "${name}");
      throw reason;`);
    const project = await openActions(manifest);
    try {
      await assert.rejects(project.call("read", null), { stage: "load", status: "failed" });
    } finally {
      await project.close();
    }
  }
  assert.equal(await readFile(file("attempts"), "utf8"), "ab");
});
