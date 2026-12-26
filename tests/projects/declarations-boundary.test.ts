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
  forbidden.push(new URL("../../plugins/cli/", import.meta.url).href);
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
  forbidden.push(new URL("../../plugins/actions/", import.meta.url).href);
  const { documentation } = await import("@just-run/declarations/documentation");
  const docs = [{ status: "available", entry: readme }];
  const invalid = await put("jr.yaml", { exports: { actions: "$/defs/lost" } });
  assert.deepEqual(await documentation({ files: [invalid] }), docs);
  forbidden.pop();
  const { describe, entry } = await import("@just-run/declarations");
  const manifest = (signature: string) => put("jr.yaml", { name: "notebook", exports: {
    actions: { count: "./text.mjs#count" }, cli: { notes: { commands: { [signature]: "$count" } } },
  } });
  const file = await manifest("count <text>");
  await assert.rejects(entry({ file, name: "notes", path: Array(1) }), /entry 需要.*path/);
  const command = () => entry({ file, name: "notes", path: ["count"] });
  const action = () => entry({ file, name: "count", kind: "action" });
  const count = await action();
  assert.partialDeepStrictEqual(count, { kind: "action", name: "count", provider: "notebook" });
  assert.deepEqual(await documentation({ files: [file] }), docs);
  await put("jr.yaml", { name: "notebook", exports: { actions: { count: "./text.mjs#count" }, cli: "$/defs/lost" } });
  assert.deepEqual(await action(), count);
  assert.deepEqual(await documentation({ files: [file] }), docs);
  forbidden.pop();
  await assert.rejects(describe({ file }), /lost/);
  await put("jr.yaml", { defaultAction: "absent" });
  assert.deepEqual(await documentation({ files: [file] }), docs);
  await assert.rejects(describe({ file }), /defaultAction/);
  await put("jr.yaml", { name: "notebook", deployment: "$/defs/notDeployed", buildRuntime: "$/defs/notBuilt",
    exports: { actions: { count: "./text.mjs#count" }, cli: { notes: { commands: { "count <text>": "$count" } } } },
  });
  assert.deepEqual(await action(), count);
  assert.partialDeepStrictEqual(await command(), { invocation: "jr notes count" });
  await assert.rejects(describe({ file }), /notDeployed|notBuilt/);
  await manifest("count <text>");
  assert.partialDeepStrictEqual(await describe({ file }), { entries: [{ kind: "action", name: "count" }] });
  assert.partialDeepStrictEqual(await command(), { invocation: "jr notes count" });

  await manifest("count <text");
  await assert.rejects(command(), /无效参数.*<text/);
  assert.deepEqual(await action(), count);
  assert.deepEqual(await documentation({ files: [file] }), docs);
  assert.deepEqual(blocked, [], "即使调用方吞掉导入错误，也不能尝试加载这些模块");
});
