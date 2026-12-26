import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectWorkspace } from "../support/workspace.ts";

// 单独成文件，利用 node --test 的进程隔离，在首次导入声明包之前设防。
test("查询声明不加载执行层、内核或业务模块；坏命令签名不阻断动作和文档查询", async t => {
  const { put } = await projectWorkspace(t);
  const readme = await put("README.md", "# Notebook\n");
  const business = await put("text.mjs", "export const count = ({text}) => text.trim().length;");
  const forbidden = ["../../plugins/execution/", "../../plugins/runtime/", "../../vendor/scheduler-core/"]
    .map(path => new URL(path, import.meta.url).href);
  forbidden.push(pathToFileURL(business).href);
  const blocked: string[] = [];
  const hooks = registerHooks({
    load(url, context, next) {
      if (forbidden.some(prefix => url.startsWith(prefix))) {
        blocked.push(url);
        throw new Error("声明查询不应加载 " + url);
      }
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { describe, entry, documentation } = await import("@just-run/declarations");
  const manifest = (signature: string) => put("jr.yaml", { name: "notebook", exports: {
    actions: { count: "./text.mjs#count" }, cli: { notes: { commands: { [signature]: "$count" } } },
  } });
  const file = await manifest("count <text>");
  const command = () => entry({ file, name: "notes", path: ["count"] });
  const action = () => entry({ file, name: "count", kind: "action" });
  const count = await action();
  assert.partialDeepStrictEqual(count, { kind: "action", name: "count", project: "notebook" });
  assert.partialDeepStrictEqual(await describe({ file }), { entries: [{ kind: "action", name: "count" }] });
  assert.partialDeepStrictEqual(await command(), { invocation: "jr notes count" });
  const docs = await documentation({ files: [file] });
  assert.deepEqual(docs, [{ status: "available", entry: readme }]);

  await manifest("count <text");
  await assert.rejects(command(), /无效参数.*<text/);
  assert.deepEqual(await action(), count);
  assert.deepEqual(await documentation({ files: [file] }), docs);
  assert.deepEqual(blocked, [], "即使调用方吞掉导入错误，也不能尝试加载这些模块");
});
