import assert from "node:assert/strict";
import { readFile, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { openProject } from "../../packages/runtime/project.ts";
import { build, publish } from "../../plugins/build/index.ts";
import { manageProject } from "../../plugins/install/install.ts";
import { selectProject } from "../../plugins/project/source.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("使用方从本地发行源安装客户端，断开发行源后仍能定位两种原生包", async t => {
  t.mock.property(process, "env", {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  });
  const { path, file, put, cleanup } = await projectWorkspace(t);
  Object.assign(process.env, { HOME: path, USERPROFILE: path, TMPDIR: path, TEMP: path, TMP: path });
  const clients = resolve(import.meta.dirname, "../../clients");
  const project = join(clients, "jr.yaml");
  await build({ file: project, args: [file("out")] }, {});
  await publish({ file: project, args: [file("out"), file("feed")] });

  const source = "../feed/jr.yaml";
  const app = await put("app/jr.yaml", { plugins: { sdk: source } });
  await manageProject("install", {}, app);
  await rename(file("feed"), file("offline"));

  const installed = dirname((await selectProject(app, "sdk", source)).file);
  const consumer = await openProject(app);
  cleanup.defer(() => consumer.close());

  for (const [language, manifest, ...files] of [
    ["python", "pyproject.toml", "jr_client/__init__.py", "jr_client/py.typed"],
    ["rust", "Cargo.toml", "Cargo.lock", "src/lib.rs"],
  ]) {
    const directory = join(installed, language);
    const result = await consumer.call("sdk.locate", { language });
    assert.deepEqual(result, { directory, manifest: join(directory, manifest) });
    for (const name of [manifest, ...files]) {
      assert.deepEqual(await readFile(join(directory, name)), await readFile(join(clients, language, name)), name);
    }
  }
  await assert.rejects(consumer.call("sdk.locate", { language: "javascript" }), /language/);
});
