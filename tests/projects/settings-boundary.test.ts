import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectWorkspace } from "../support/workspace.ts";

test("普通 Node 取值不加载管理、发现、声明或 CLI 模块", async t => {
  const lab = await projectWorkspace(t);
  const entry = pathToFileURL(join(import.meta.dirname, "../../plugins/settings/index.ts")).href;
  const forbidden = ["manager", "declarations", "cli"].map(name =>
    pathToFileURL(join(import.meta.dirname, "../../plugins", name) + "/").href);
  const script = `
    import { registerHooks } from "node:module";
    import assert from "node:assert/strict";
    const [entry, paths, root] = process.argv.slice(1);
    const forbidden = JSON.parse(paths);
    registerHooks({ resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (forbidden.some(path => result.url.startsWith(path))) {
        throw new Error("普通取值加载了上游模块: " + result.url);
      }
      return result;
    } });
    const { createSettings } = await import(entry);
    const settings = createSettings({ id: "fixture", fields: { quality: 80 } },
      { home: root, cwd: root, jrHome: root + "/global", env: {} });
    assert.deepEqual((await settings.resolve()).values, { quality: 80 });
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script, entry, JSON.stringify(forbidden), lab.path], {
    cwd: lab.path, encoding: "utf8", timeout: 15_000, windowsHide: true,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
});
