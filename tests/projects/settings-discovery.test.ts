import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { symlink, unlink } from "node:fs/promises";
import { test } from "node:test";
import { invocation } from "../../plugins/cli/invocation.ts";
import { descriptionBlock } from "../../plugins/build/descriptions.ts";
import { readSettingsDeclaration } from "../../plugins/declarations/settings.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { findSettings, listSettings, sharedSettingsDeclarations } from "../../plugins/manager/settings-discovery.ts";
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
      { names: ["left"], id: image.id, version: "1.0.0", source: file("a/jr.yaml") },
      { names: ["right"], id: "@other/image", version: "1.0.0", source: file("b/jr.yaml") },
      { names: ["tools"], id: app.id, version: "2.0.0", source: file("app/jr.yaml") },
    ]));
    assert.deepEqual(await findSettings("left"), image);
    assert.deepEqual(await findSettings("right"), { id: "@other/image", schema });
    assert.deepEqual(await findSettings("tools"), app);
    await assert.rejects(findSettings("image"), /挂载名/);
  });
  assert(!existsSync(file("b/loaded")));
});

test("直接包依赖按安装的清单切版；内联 Schema 的 $ref 不当作清单引用", async t => {
  const { put, path, file } = await projectWorkspace(t);
  await put("package.json", { dependencies: { [image.id]: "*" } });
  await put("jr.yaml", { plugins: { pkg: { package: image.id } }, exports: { cli: { photo: "pkg#cli/image" } } });
  const pkg = "node_modules/" + image.id;
  for (const [version, settings] of [["1.0.0", image], ["2.0.0", { id: image.id, schema }]] as const) {
    await put(pkg + "/package.json", { name: image.id, version });
    const { id: _id, ...withoutId } = settings;
    await put(pkg + "/jr.yaml", { version: "./package.json#/version", settings: withoutId, exports: { cli } });
    assert.deepEqual(await listSettings(path), [{ names: ["pkg", "photo"], id: image.id, version, source: file(pkg + "/jr.yaml") }]);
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
      { names: ["source", "broken"], id: "other", version: "local", source: file("bad/jr.yaml") },
      { names: ["lib", "photo"], id: image.id, version: "local", source: file("lib/jr.yaml") },
    ]));
    assert.deepEqual(await findSettings("photo", file("app")), image);
    await assert.rejects(findSettings("image", file("app")), /挂载名/);
    for (const [lookup, reason] of [
      [() => findSettings("broken", file("app")), /settings\.schema/],
      [() => findSettings("image", file("PRIVATE_MARKER")), /--in/],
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
    assert.deepEqual((await listSettings()).map(({ id, names }) => [id, names]), [
      [image.id, ["first", "image"]], ["other", ["second", "image"]],
    ]);
    assert.deepEqual(await findSettings(image.id), image);
    await assert.rejects(findSettings("image"), /不唯一/);
  });
});

test("省略 id 只从提供方正式 package.json 推导，并在声明中内联", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("provider/package.json", { name: "@fixture/original", version: "1.0.0", metadata: "x".repeat(1024 * 1024) });
  await put("provider/parts/settings.json", { settings: { fields: image.fields } });
  await put("provider/jr.yaml", {
    name: "misleading", settings: "./parts/settings.json#/settings", exports: { cli },
  });
  await put("app/jr.yaml", {
    plugins: { alias: "../provider/jr.yaml" }, exports: { cli: { renamed: "alias#cli/image" } },
  });
  assert.deepEqual(await listSettings(file("app")), [{ names: ["alias", "renamed"], id: "@fixture/original", version: "local", source: file("provider/jr.yaml") }]);
  assert.deepEqual(await findSettings("renamed", file("app")), { id: "@fixture/original", fields: image.fields });
  // 同一份文件显式用作清单数据时仍受读取预算约束。
  await assert.rejects(readAll(file("provider/jr.yaml"), { version: "./package.json#/version" }), /package\.json.*超限/);
  await put("provider/package.json", { name: "bad/path" });
  await assert.rejects(findSettings("renamed", file("app")), /settings.id/);
  await put("provider/package.json", '{"name":"first","name":"second"}');
  await assert.rejects(findSettings("renamed", file("app")), /settings.id/);
  if (process.platform !== "win32") {
    const outside = await put("package.json", { name: "borrowed" });
    const path = file("provider/package.json");
    await unlink(path);
    await symlink(outside, path);
    await assert.rejects(findSettings("renamed", file("app")), /settings.id/);
  }
});

test("两个直接依赖指向同一个无描述脚本时，按各自别名查设置，不自动登记命令名", async t => {
  const { put, file } = await projectWorkspace(t);
  const python = { id: "python-kit", fields: { python: { type: "string", shared: true } } };
  const shell = { id: "shell-kit", fields: { shell: { type: "string", shared: true } } };
  await put("tool.mjs", 'throw new Error("不得运行脚本");');
  const exports = { cli: { tool: "../tool.mjs" } };
  await put("a/jr.yaml", { settings: python, exports });
  await put("b/jr.yaml", { settings: shell, exports });
  await put("app/jr.yaml", { plugins: { a: "../a/jr.yaml", b: "../b/jr.yaml" } });
  const project = file("app");
  assert.deepEqual(await listSettings(project), [
    { names: ["a"], id: python.id, version: "local", source: file("a/jr.yaml") },
    { names: ["b"], id: shell.id, version: "local", source: file("b/jr.yaml") },
  ]);
  assert.deepEqual(await sharedSettingsDeclarations(project), [python, shell]);
  await assert.rejects(findSettings("a.tool", project), /未发现该设置/);
  // 全局工具仍枚举直接依赖的命令，不能按共同的脚本路径合并两个提供方。
  await put("home/jr.yaml", { plugins: { a: "../a/jr.yaml", b: "../b/jr.yaml" } });
  await invocation.run({ file: undefined }, async () => {
    assert.deepEqual((await listSettings()).map(row => row.names), [["a", "tool"], ["b", "tool"]]);
    assert.deepEqual(await findSettings("a"), python);
    assert.deepEqual(await findSettings("b"), shell);
    await assert.rejects(findSettings("tool"), /不唯一/);
  });
});

test("根项目及仅动作依赖按声明发现，多个入口不重复且稳定标识可点查", async t => {
  const { put, file } = await projectWorkspace(t);
  const kit = { id: "action-kit", fields: { python: { type: "string", shared: true } } };
  await put("kit/jr.yaml", { version: "2", settings: kit, exports: { actions: { scale: "./never.mjs" } } });
  await put("kit/never.mjs", 'throw new Error("不得加载");');
  const app = { id: "root-app", fields: { private: "yes" } };
  await put("app/jr.yaml", { settings: app, plugins: { kit: "../kit/jr.yaml" } });
  assert.deepEqual(await listSettings(file("app")), [
    { id: "root-app", version: "local", source: file("app/jr.yaml"), names: [] },
    { id: "action-kit", version: "2", source: file("kit/jr.yaml"), names: ["kit"] },
  ]);
  assert.deepEqual(await findSettings("action-kit", file("app")), kit);
  assert.deepEqual(await sharedSettingsDeclarations(file("app")), [app, kit]);
  await put("kit/jr.yaml", { version: "2", settings: kit, exports: { actions: { scale: "./never.mjs" }, cli: {
    one: { call: "./never.mjs" }, two: { call: "./never.mjs" },
  } } });
  assert.deepEqual((await listSettings(file("app")))[1].names, ["kit"]);
  await assert.rejects(findSettings("kit.two", file("app")), /未发现该设置/);
  await put("app/jr.yaml", { settings: app, plugins: { kit: "../kit/jr.yaml" },
    exports: { cli: { first: "kit#cli/one", second: "kit#cli/two" } } });
  const rows = await listSettings(file("app"));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1].names, ["kit", "first", "second"]);
  assert.deepEqual(await findSettings("second", file("app")), kit);
});

test("不同来源同一标识不能按标识或设置别名选择", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("a/jr.yaml", { settings: { id: "same", fields: { a: 1 } } });
  await put("b/jr.yaml", { settings: { id: "same", fields: { b: 2 } } });
  await put("app/jr.yaml", { plugins: { a: "../a/jr.yaml", b: "../b/jr.yaml" } });
  assert.equal((await listSettings(file("app"))).length, 2);
  await assert.rejects(findSettings("same", file("app")), /不唯一/);
  await assert.rejects(findSettings("a", file("app")), /同一 settings.id/);
});

test("全局环境能发现仅动作直接依赖，但不穿透中间项目的私有绑定", async t => {
  const { put } = await projectWorkspace(t);
  const settings = { id: "global-action", fields: { python: { type: "string", shared: true } } };
  await put("home/jr.yaml", { plugins: { action: "../action/jr.yaml" } });
  await put("action/jr.yaml", { settings, exports: { actions: { run: "./never.mjs" } } });
  await invocation.run({ file: undefined }, async () => {
    assert.deepEqual((await listSettings()).map(row => [row.id, row.names]), [["global-action", ["action"]]]);
    assert.deepEqual(await findSettings("global-action"), settings);
    assert.deepEqual(await sharedSettingsDeclarations(), [settings]);
    await put("home/jr.yaml", { plugins: { bridge: "../bridge/jr.yaml" } });
    for (const exports of [undefined, {}]) {
      await put("bridge/jr.yaml", { plugins: { action: "../action/jr.yaml" }, exports });
      assert.deepEqual(await listSettings(), []);
      assert.deepEqual(await sharedSettingsDeclarations(), []);
      await assert.rejects(findSettings(settings.id), /未发现该设置/);
    }
  });
});

test("跨层只由实际挂载的命令带出设置，不打开动作 Schema 或穿透私有依赖", async t => {
  const { put, file } = await projectWorkspace(t);
  const visible = { id: "transitive-kit", fields: { python: { type: "string", shared: true } } };
  await put("kit/jr.yaml", {
    settings: visible, defaultAction: "scale",
    exports: { cli: { resize: { call: "$scale" } }, actions: {
      scale: { module: "./never.mjs", schema: "./missing.json" },
      crop: "./never.mjs",
    } },
  });
  await put("kit/never.mjs", 'throw new Error("不得加载");');
  await put("private/jr.yaml", {
    settings: { id: "private-kit", schema: "./private.json" },
    exports: { actions: { hidden: "./never.mjs" } },
  });
  await put("bridge/jr.yaml", {
    plugins: { kit: "../kit/jr.yaml", internal: "../private/jr.yaml" },
    exports: { cli: { draw: "kit#cli/resize" } },
  });
  const plugins = { bridge: "../bridge/jr.yaml", mirror: "../bridge/jr.yaml" };
  for (const exports of [undefined, {}]) {
    await put("app/jr.yaml", { plugins, exports });
    assert.deepEqual(await listSettings(file("app")), []);
    await assert.rejects(findSettings(visible.id, file("app")), /未发现该设置/);
  }
  await put("app/jr.yaml", { plugins, exports: { cli: { one: "bridge#cli/draw", two: "mirror#cli/draw" } } });
  assert.deepEqual(await listSettings(file("app")), [
    { id: visible.id, version: "local", source: file("kit/jr.yaml"), names: ["one", "two"] },
  ]);
  assert.deepEqual(await findSettings(visible.id, file("app")), visible);
  assert.deepEqual(await sharedSettingsDeclarations(file("app")), [visible]);
});

test("无来源键的旧制品仍能查询其内联声明，不执行制品", async t => {
  const { put, file } = await projectWorkspace(t);
  const settings = { id: "artifact-original", fields: { quality: 80 } };
  await put("provider/jr.yaml", { name: "provider", version: "1", settings,
    exports: { cli: { image: { call: "./never.mjs" } } } });
  const author = await readAll(await put("author/jr.yaml", {
    name: "author", version: "2", plugins: { provider: "../provider/jr.yaml" },
    exports: { cli: { draw: "provider#cli/image" } },
  }));
  const entry = await commandTree(author, "draw");
  assert(entry.settings);
  const built = { ...entry, settings: { declaration: readSettingsDeclaration(entry.settings) } };
  const block = descriptionBlock(author, built, new Map([["draw", built]]), [], new Map());
  await put("release/draw.mjs", 'throw new Error("不得执行");' + block.toString());
  await put("release/jr.yaml", { name: "author", version: "2", exports: { cli: { draw: "./draw.mjs" } } });
  assert.deepEqual(await findSettings("artifact-original", file("release")), settings);
  assert.deepEqual(await findSettings("draw", file("release")), settings);
});
