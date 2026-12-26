import assert from "node:assert/strict";
import { access, readFile, rename } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { openActions } from "../../plugins/runtime/actions.ts";
import { build, publish } from "../../plugins/build/index.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { clientPackages } from "../support/client-packages.ts";
import { projectWorkspace } from "../support/workspace.ts";

for (const { language, manifest, files } of clientPackages) {
  test(language + " 客户端：从源码和断开发行源后的安装目录定位原生包", async t => {
    t.mock.property(process, "env", { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot });
    const { path, file, put, cleanup } = await projectWorkspace(t);
    Object.assign(process.env, { HOME: path, USERPROFILE: path, TMPDIR: path, TEMP: path, TMP: path });
    const client = resolve(import.meta.dirname, "../../plugins/client-" + language);
    const project = join(client, "jr.yaml");
    const sourceApp = await put("source/jr.yaml", { plugins: { sdk: project } });
    const sourceConsumer = await openActions(sourceApp);
    cleanup.defer(() => sourceConsumer.close());
    assert.deepEqual(await sourceConsumer.call("sdk.locate", {}), { directory: client, manifest: join(client, manifest) });

    await build({ file: project, args: [file("out")] }, {});
    await publish({ file: project, args: [file("out"), file("feed")] });
    const source = "../feed/jr.yaml";
    const app = await put("app/jr.yaml", { plugins: { sdk: source } });
    await manageDependencies("install", {}, app);
    await rename(file("feed"), file("offline"));
    const installed = dirname((await selectDependency(app, "sdk", source)).file);
    const consumer = await openActions(app);
    cleanup.defer(() => consumer.close());
    assert.deepEqual(await consumer.call("sdk.locate", {}), { directory: installed, manifest: join(installed, manifest) });
    for (const name of [manifest, ...files]) {
      assert.deepEqual(await readFile(join(installed, name)), await readFile(join(client, name)), name);
    }
    await assert.rejects(consumer.call("sdk.locate", { language }), /language/);
    for (const other of clientPackages) {
      if (other.language !== language) await assert.rejects(access(join(installed, other.manifest)), { code: "ENOENT" });
    }
  });
}
