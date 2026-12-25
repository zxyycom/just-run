import assert from "node:assert/strict";
import { access, readFile, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { openProject } from "../../plugins/runtime/project.ts";
import { build, publish } from "../../plugins/build/index.ts";
import { manageProject } from "../../plugins/install/install.ts";
import { selectProject } from "../../plugins/project/source.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("分别安装客户端插件，断开发行源后定位各自原生包", async t => {
  t.mock.property(process, "env", { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
  const { path, file, put, cleanup } = await projectWorkspace(t);
  Object.assign(process.env, { HOME: path, USERPROFILE: path, JR_HOME: file("home"), TMPDIR: path, TEMP: path, TMP: path });
  for (const [language, manifest, ...files] of [
    ["python", "pyproject.toml", "jr_client/__init__.py", "jr_client/py.typed"],
    ["rust", "Cargo.toml", "Cargo.lock", "src/lib.rs"],
  ]) {
    const client = resolve(import.meta.dirname, "../../plugins/client-" + language);
    const project = join(client, "jr.yaml");
    const sourceApp = await put(language + "/source/jr.yaml", { plugins: { sdk: project } });
    const sourceConsumer = await openProject(sourceApp);
    try {
      assert.deepEqual(await sourceConsumer.call("sdk.locate", {}), { directory: client, manifest: join(client, manifest) });
    } finally {
      await sourceConsumer.close();
    }
    await build({ file: project, args: [file(language + "/out")] }, {});
    await publish({ file: project, args: [file(language + "/out"), file(language + "/feed")] });
    const source = "../feed/jr.yaml";
    const app = await put(language + "/app/jr.yaml", { plugins: { sdk: source } });
    await manageProject("install", {}, app);
    await rename(file(language + "/feed"), file(language + "/offline"));
    const installed = dirname((await selectProject(app, "sdk", source)).file);
    const consumer = await openProject(app);
    cleanup.defer(() => consumer.close());
    assert.deepEqual(await consumer.call("sdk.locate", {}), { directory: installed, manifest: join(installed, manifest) });
    for (const name of [manifest, ...files]) {
      assert.deepEqual(await readFile(join(installed, name)), await readFile(join(client, name)), name);
    }
    await assert.rejects(consumer.call("sdk.locate", { language }), /language/);
    await assert.rejects(access(join(installed, language === "python" ? "Cargo.toml" : "pyproject.toml")), { code: "ENOENT" });
  }
});
