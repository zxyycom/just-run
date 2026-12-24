import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { invocation } from "../../plugins/cli/invocation.ts";
import { findSettings, listSettings } from "../../plugins/settings/discovery.ts";
import { projectWorkspace } from "../support/workspace.ts";

const image = { id: "@fixture/image", fields: { quality: 80 } };
const schema = {
  type: "object", properties: { quality: { $ref: "#/$defs/quality" } },
  $defs: { quality: { type: "integer", default: 90 } },
};
const cli = { image: { call: "./main.mjs" } };

test("改挂保留原提供方及外置 Schema 的基准；嵌入子命令不改变根命令的归属", async t => {
  const { put, file } = await projectWorkspace(t);
  const provider = { name: "image", version: "1.0.0", exports: { cli } };
  await put("a/jr.yaml", { ...provider, settings: image });
  await put("b/jr.yaml", { ...provider, settings: "./spec/parts.yaml#/settings" });
  await put("b/spec/parts.yaml", { settings: { id: "@other/image", schema: "./schema.json" } });
  await put("b/spec/schema.json", schema);
  await put("b/main.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("loaded", import.meta.url), ""); export default () => null;`);
  await put("bridge/jr.yaml", {
    plugins: { a: "../a/jr.yaml", b: "../b/jr.yaml" },
    exports: { cli: { one: "a#cli/image", two: "b#cli/image" } },
  });
  const app = { id: "app", fields: { language: "zh" } };
  const root = await put("app/jr.yaml", {
    plugins: { bridge: "../bridge/jr.yaml" }, version: "2.0.0", settings: app,
    exports: { cli: {
      left: "bridge#cli/one", right: "bridge#cli/two",
      tools: { commands: { draw: "bridge#cli/two" } },
    } },
  });
  await invocation.run({ file: root }, async () => {
    assert.deepEqual(new Set(await listSettings()), new Set([
      { name: "left", id: image.id, version: "1.0.0" },
      { name: "right", id: "@other/image", version: "1.0.0" },
      { name: "tools", id: app.id, version: "2.0.0" },
    ]));
    assert.deepEqual(await findSettings("left"), image);
    assert.deepEqual(await findSettings("right"), { id: "@other/image", schema });
    assert.deepEqual(await findSettings("tools"), app);
    await assert.rejects(findSettings("image"), /挂载名/);
  });
  assert(!existsSync(file("b/loaded")));
});

test("直接包依赖按安装的清单切版；内联 Schema 的 $ref 不当作清单引用", async t => {
  const { put, path } = await projectWorkspace(t);
  await put("package.json", { dependencies: { [image.id]: "*" } });
  await put("jr.yaml", { plugins: { pkg: { package: image.id } }, exports: { cli: { photo: "pkg#cli/image" } } });
  const pkg = "node_modules/" + image.id;
  for (const [version, settings] of [["1.0.0", image], ["2.0.0", { id: image.id, schema }]] as const) {
    await put(pkg + "/package.json", { name: image.id, version });
    await put(pkg + "/jr.yaml", { version: "./package.json#/version", settings, exports: { cli } });
    assert.deepEqual(await listSettings(path), [{ name: "photo", id: image.id, version }]);
    assert.deepEqual(await findSettings("photo", path), settings);
  }
});

test("片段挂载不借外层 id，越界 Schema 不得从提供方目录外读取", async t => {
  const { put, file } = await projectWorkspace(t);
  const provider = { defs: { photo: { call: "./main.mjs" } } };
  await put("app/jr.yaml", {
    settings: { id: "outer", fields: {} }, plugins: { lib: "../lib/jr.yaml" },
    exports: { cli: { shot: "lib#/defs/photo" } },
  });
  const lookup = () => findSettings("shot", file("app"));
  await put("lib/jr.yaml", provider);
  await assert.rejects(lookup(), /挂载名/);
  await put("lib/jr.yaml", { ...provider, settings: { fields: image.fields } });
  await assert.rejects(lookup(), /settings.id/);
  await put("outside.json", schema);
  await put("lib/jr.yaml", { ...provider, settings: { id: image.id, schema: "../outside.json" } });
  await assert.rejects(lookup(), /settings.schema/);
  await put("lib/jr.yaml", { ...provider, settings: image });
  assert.deepEqual(await lookup(), image);
});

test("全局入口不猜本地同名命令；项目点查不打开无关 Schema，不回显无效输入", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("home/jr.yaml", { plugins: { lib: "../lib/jr.yaml" } });
  await put("lib/jr.yaml", { settings: image, exports: { cli } });
  await put("app/jr.yaml", {
    plugins: { source: "../bad/jr.yaml", lib: "../lib/jr.yaml" },
    exports: { cli: { broken: "source#cli/image", photo: "lib#cli/image", ...cli } },
  });
  await put("bad/jr.yaml", { settings: { id: "other", schema: "./bad.json" }, exports: { cli } });
  await put("bad/bad.json", "PRIVATE_MARKER");
  await invocation.run({ file: undefined }, async () => {
    assert.deepEqual(await findSettings("image"), image);
    assert.deepEqual(new Set(await listSettings(file("app"))), new Set([
      { name: "broken", id: "other", version: "local" },
      { name: "photo", id: image.id, version: "local" },
    ]));
    assert.deepEqual(await findSettings("photo", file("app")), image);
    await assert.rejects(findSettings("image", file("app")), /挂载名/);
    for (const [lookup, reason] of [
      [() => findSettings("broken", file("app")), /settings\.schema/],
      [() => findSettings("image", file("PRIVATE_MARKER")), /--project/],
    ] as const) {
      await assert.rejects(lookup(), error => {
        assert(error instanceof Error);
        assert.match(error.message, reason);
        assert.doesNotMatch(error.message, /PRIVATE_MARKER/);
        assert.equal(error.cause, undefined);
        return true;
      });
    }
    await put("home/jr.yaml", { plugins: { first: "../lib/jr.yaml", second: "../bad/jr.yaml" } });
    await assert.rejects(findSettings("image"), /重名/);
  });
});
