import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

test("普通取值和动态请求预检不加载管理、声明、CLI、执行器或内核，按需取值才执行动作", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "exports: {actions: {defaults: ./defaults.mjs}}");
  await lab.put("global/defaults.mjs", "export default ({ n }) => ({ quality: n + 1 });");
  await lab.put("global/settings/fixture/settings.jr/policy.yaml", {
    provides: ["quality"], defs: { input: { n: 84 } }, run: { $defaults: { $ref: "#/defs/input" } },
  });
  const entry = new URL("../../plugins/settings/index.ts", import.meta.url).href;
  const forbidden = ["plugins/manager", "plugins/declarations", "plugins/cli", "plugins/execution", "vendor/scheduler-core"]
    .map(path => new URL("../../" + path + "/", import.meta.url).href);
  const script = `
    import { registerHooks } from "node:module";
    import assert from "node:assert/strict";
    const [entry, paths, root] = process.argv.slice(1);
    const forbidden = JSON.parse(paths);
    const hooks = registerHooks({ resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (forbidden.some(path => result.url.startsWith(path))) {
        throw new Error("普通取值加载了上游模块: " + result.url);
      }
      return result;
    } });
    const { createSettings } = await import(entry);
    const settings = createSettings({ id: "fixture", fields: { quality: 80, format: "png" } },
      { home: root, cwd: root, jrHome: root + "/global", env: {} });
    assert.deepEqual((await settings.resolve("format")).values, { format: "png" });
    assert.equal(settings.inspect("quality").requests.length, 1);
    assert.throws(() => settings.resolveSync("quality"), /异步/);
    assert.deepEqual((await settings.resolve("quality", { quality: 75 })).values, { quality: 75 });
    hooks.deregister();
    assert.deepEqual((await settings.resolve("quality")).values, { quality: 85 });
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, entry, JSON.stringify(forbidden), lab.path], {
    cwd: lab.path, encoding: "utf8", timeout: 15_000, windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
});
