import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectWorkspace } from "../support/workspace.ts";

// 单独成文件，利用 node --test 的进程隔离，在首次导入声明包之前设防。
test("文档、动作与命令按需读取声明，不加载执行层、内核或业务模块", async t => {
  const { put } = await projectWorkspace(t);
  const readme = await put("README.md", "# Notebook\n");
  const business = await put("text.mjs", "export const count = ({text}) => text.trim().length;");
  const sourceUrl = (path: string) => new URL(path, import.meta.url).href;
  const actionsPath = sourceUrl("../../plugins/actions/");
  const cliPath = sourceUrl("../../plugins/cli/");
  const forbidden = new Set([
    actionsPath, cliPath, pathToFileURL(business).href,
    sourceUrl("../../plugins/execution/"), sourceUrl("../../plugins/runtime/"), sourceUrl("../../vendor/scheduler-core/"),
  ]);
  const blocked: string[] = [];
  const hooks = registerHooks({
    load(url, context, next) {
      for (const prefix of forbidden) if (url.startsWith(prefix)) {
        blocked.push(url);
        throw new Error("声明查询不应加载 " + url);
      }
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { documentation } = await import("@just-run/declarations/documentation");
  const file = await put("jr.yaml", { exports: { actions: "$/defs/lost" } });
  assert.deepEqual(await documentation({ files: [file] }), [{ status: "available", entry: readme }]);
  forbidden.delete(actionsPath);
  const { describe, entry } = await import("@just-run/declarations");
  const actions = { count: "./text.mjs#count" };
  const action = () => entry({ file, name: "count", kind: "action" });
  await put("jr.yaml", { exports: { actions, cli: "$/defs/lost" } });
  assert.partialDeepStrictEqual(await action(), { kind: "action", name: "count" });
  forbidden.delete(cliPath);
  await assert.rejects(describe({ file }), /lost/);

  const { references } = await import("@just-run/declarations/references");
  const command = () => entry({ file, name: "notes", path: ["count"] });
  const cli = { notes: { commands: { "count <text>": "$count" } } };
  await put("jr.yaml", { exports: { actions, cli }, buildRuntime: "$/defs/notBuilt" });
  assert.partialDeepStrictEqual(await command(), { invocation: "jr notes count" });
  await assert.rejects(describe({ file }), /notBuilt/);
  await put("jr.yaml", { exports: { actions, cli } });
  assert.partialDeepStrictEqual(await describe({ file }), { entries: [{ kind: "action", name: "count" }] });
  assert.deepEqual(await references({ file }), [
    { field: "/exports/actions/count", path: business, kind: "module", phase: "runtime" },
  ]);

  await put("jr.yaml", { exports: { actions, cli: { notes: { commands: { "count <text": "$count" } } } } });
  await assert.rejects(command(), /无效参数.*<text/);
  assert.partialDeepStrictEqual(await action(), { name: "count" });
  assert.deepEqual(blocked, [], "即使调用方吞掉导入错误，也不能尝试加载这些模块");
});
