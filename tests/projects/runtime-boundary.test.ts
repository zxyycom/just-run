import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { openActions } from "../../plugins/runtime/actions.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { invokeCommand } from "../../plugins/manager/dispatch.ts";
import { checkRuntime, currentRuntime, withRuntime } from "../../plugins/sources/release.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("并发调用跨过异步边界仍按各自的 JR 版本校验，构建标识也须匹配", async () => {
  const left = "1.2.3-rc.1+left", right = "1.2.3-rc.1+right";
  await Promise.all([[left, right], [right, left]].map(([version, other]) => withRuntime(version, async () => {
    await Promise.resolve();
    assert.equal(currentRuntime(other), version);
    checkRuntime(version, "app.yaml");
    assert.throws(() => checkRuntime(other, "app.yaml"), /app\.yaml runtime/);
  })));
  assert.equal(currentRuntime(), undefined);
  // 没有启动器才能继承；已进入但身份未知的宿主不能借用父进程版本。
  assert.equal(currentRuntime(left), left);
  assert.equal(withRuntime(right, () => withRuntime(undefined, () => currentRuntime(left))), undefined);
});

test("查询不要求宿主；打开根项目、选中依赖和复用绑定时都检查当前宿主", async t => {
  const { put, file, cleanup } = await projectWorkspace(t);
  const app = await put("app.yaml", {
    version: "0.1.0", runtime: "0.1.0", exports: { actions: { read: "./read.mjs" } },
  });
  await put("read.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), "");
    export default () => 42;`);
  assert.partialDeepStrictEqual(await queryEntries({ kind: "action", name: "read" }, app), { name: "read", runtime: "0.1.0" });
  await assert.rejects(openActions(app), /app\.yaml runtime.*0\.1\.0.*未知/);
  const consumer = await put("consumer.yaml", { plugins: { app: "./app.yaml" } });
  const project = await openActions(consumer);
  cleanup.defer(() => project.close());
  const call = () => project.call("app.read", null);
  await assert.rejects(call(), { stage: "load", message: /app\.yaml runtime.*0\.1\.0.*未知/ });
  assert(!existsSync(file("loaded")));
  assert.equal(await withRuntime("0.1.0", call), 42);
  assert(existsSync(file("loaded")));

  const changed = { stage: "load", message: /app\.yaml runtime.*0\.1\.0.*0\.2\.0/ };
  await assert.rejects(withRuntime("0.2.0", call), changed);
  const root = await withRuntime("0.1.0", () => openActions(app));
  cleanup.defer(() => root.close());
  const read = () => root.call("read", null);
  assert.equal(await withRuntime("0.1.0", read), 42);
  await assert.rejects(withRuntime("0.2.0", read), changed);
});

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
  const command = (...args: string[]) => invokeCommand(args, file("app.yaml"));
  const a = { exitCode: 0, stdout: "A", stderr: "" };
  await app("book.other");
  assert.deepEqual(await command("one"), a);
  await assert.rejects(command("both", "second"), /找不到命令.*lib#cli\/book\.other/);
  await put("lib.yaml", { ...lib, exports: { cli: { forward: "book#cli/other" } } });
  await app("forward");
  assert.deepEqual(await command("both", "first"), a);
  assert.deepEqual(await command("both", "second"), { exitCode: 0, stdout: "B", stderr: "" });
});

test("不同入口抛出同一错误对象时，首次加载都不能自动重放初始化", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("shared.mjs", 'export const reason = new Error("not ready");');
  for (const name of ["a", "b"]) {
    const manifest = await put(name + ".yaml", { plugins: { read: "./" + name + ".mjs" } });
    await put(name + ".mjs", `import { appendFileSync } from "node:fs";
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
