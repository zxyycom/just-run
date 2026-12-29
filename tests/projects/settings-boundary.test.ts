import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import type { RunSettingsRequest } from "@just-run/settings/explicit";
import { sourceConsumer } from "./fixtures/source-consumer.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("不安装 Local 和 Execution 也能校验声明、读取分层和显式执行请求；主入口不能退回默认值", async t => {
  const { file, put, add, expose, run } = await sourceConsumer(t);
  for (const name of ["contracts", "schema", "paths"]) await add(name);
  const installLayers = await add("settings", ["yaml", "@just-run/dsl"]);
  await expose("settings");
  await run("settings-consumer.mjs", "schema");

  await add("dsl");
  await installLayers();
  const policy = { defs: { input: { n: 84 } }, run: { $defaults: { $ref: "#/defs/input" } } };
  await put("global/settings/@demo/image/settings.jr/policy.yaml", { provides: ["quality"], load: "each", ...policy });
  await run("settings-consumer.mjs", "layers");
  await run("settings-consumer.mjs", "default");

  const entry = await put("app/explicit.mjs", 'export * from "@just-run/settings/explicit";');
  const explicit: typeof import("@just-run/settings/explicit") = await import(pathToFileURL(entry).href);
  const context = { home: file("home"), cwd: file("app"), jrHome: file("global"), env: {} };
  const declaration = { id: "@demo/image", fields: { quality: 80, width: { type: "integer", shared: true }, format: "png" } };
  const shared = await put("global/settings/.shared.yaml", "width: {$double: 32}");
  const passive = explicit.createSettings(declaration, context);
  assert.deepEqual(passive.inspect("width").requests, [{ file: shared, provides: ["width"], load: "first" }]);
  assert.deepEqual((await passive.resolve(["quality", "format"], { quality: 0 })).values, { quality: 0, format: "png" });
  await assert.rejects(passive.resolve("quality"), /RunSettingsRequest/);
  await assert.rejects(passive.resolve("width"), /RunSettingsRequest/);

  let quality = 84;
  const execute: RunSettingsRequest = async (request, root) => {
    assert.equal(root, context.jrHome);
    assert.deepEqual(request, policy);
    return { quality: quality++ };
  };
  const settings = explicit.createSettings(declaration, context, execute);
  assert.equal((await settings.resolve("quality")).values.quality, 84);
  assert.equal((await settings.resolve("quality")).values.quality, 85);
  let widthCalls = 0;
  const widths = explicit.createSharedSettings([declaration], context, async request => {
    assert.deepEqual(request, { run: { $double: 32 } });
    widthCalls++;
    return 64;
  });
  assert.equal((await widths.resolve()).values.width, 64);
  assert.equal((await widths.resolve()).values.width, 64);
  assert.equal(widthCalls, 1);
});

test("全局入口只在实际需要时装配；取值和已授权回调都只认全局本地动作", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  const declaration = { id: "fixture", fields: { quality: 80 } };
  await put("jr.yaml", "exports: {actions: {defaults: ./wrong.mjs}}");
  const actions = { defaults: "./policy.mjs", double: "./policy.mjs#double" };
  await put("global/jr.yaml", { exports: { actions, cli: { broken: { $ref: "#/missing" } } } });
  await put("global/policy.mjs", "export default ({ n }) => ({ quality: n + 1 }); export const double = n => n * 2;");
  const request = await put("home/.config/jr/settings/fixture/settings.jr/policy.yaml", {
    provides: ["quality"], load: "each", defs: { input: { n: 84 } }, run: { $defaults: { $ref: "#/defs/input" } },
  });
  await put("home/.config/jr/settings/.providers.yaml", { providers: { calculate: {
    use: "action", with: { action: "double" }, allow: [{ plugin: "fixture", profile: "default", field: "transform" }],
  } } });
  const selection = { plugin: "fixture", field: "transform", from: "calculate" };
  const loaded: string[] = [];
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (/^@just-run\/(?:local|declarations|execution)(?:\/|$)/.test(specifier)) loaded.push(specifier);
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const { createSettings, bindSettingsCallback } = await import("../../plugins/settings/index.ts");
  const settings = createSettings(declaration, context);
  assert.equal(settings.inspect().requests.length, 1);
  assert.deepEqual((await settings.resolve({ quality: 75 })).values, { quality: 75 });
  const inline = await settings.set("user", "quality", '{"$double":39}');
  assert.deepEqual(settings.inspect().requests, [{ file: inline.file, provides: ["quality"], load: "first" }]);
  assert.equal((await settings.check()).ok, false);
  assert.deepEqual((await settings.resolve("quality", { quality: 70 })).values, { quality: 70 });
  assert.throws(() => bindSettingsCallback({ ...selection, field: "other" }, context), /未授权/);
  const callback = bindSettingsCallback(selection, context);
  assert.deepEqual(loaded, []);
  assert.equal((await settings.resolve("quality")).values.quality, 78);
  assert(loaded.length > 0, "首次动作取值应能观察到执行依赖加载");
  await settings.unset("user", "quality");
  assert.deepEqual(await settings.resolve(), { values: { quality: 85 }, sources: { quality: request } });
  assert.equal(await callback.call(21), 42);
  await put("global/jr.yaml", { exports: { actions }, deployment: { defaults: { action: "remote" }, double: { action: "remote" } } });
  await assert.rejects(settings.resolve(), /仅支持本地动作/);
  await settings.set("user", "quality", '{"$double":40}');
  await assert.rejects(settings.resolve("quality"), /仅支持本地动作/);
  await assert.rejects(callback.call(21), { code: "configuration" });
});

test("取值和授权回调都不能把组合内部的部署动作当成本地实现", async t => {
  const { createSettings, bindSettingsCallback } = await import("../../plugins/settings/index.ts");
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  const actions = { policy: "./policy.yaml", double: "./double.mjs" };
  for (const root of ["global", "provider"]) {
    const name = root === "global" ? "policy" : "lib.policy";
    if (root === "provider") await put("global/jr.yaml", { plugins: { lib: "../provider/jr.yaml" } });
    await put(root + "/policy.yaml", "run: {$double: 21}");
    const loaded = file(root + "/loaded");
    await put(root + "/double.mjs", `import { writeFileSync } from "node:fs";
      writeFileSync(new URL("./loaded", import.meta.url), "");
      export default value => value * 2;`);
    await put("home/.config/jr/settings/fixture/settings.yaml", { quality: { ["$" + name]: null } });
    await put("home/.config/jr/settings/.providers.yaml", { providers: { route: {
      use: "action", with: { action: name }, allow: [{ plugin: "fixture", profile: "default", field: "via" }],
    } } });
    const settings = createSettings({ id: "fixture", fields: { quality: 80 } }, context);
    const callback = bindSettingsCallback({ plugin: "fixture", field: "via", from: "route" }, context);
    await put(root + "/jr.yaml", { exports: { actions }, deployment: { double: { action: "remote" } } });
    await assert.rejects(settings.resolve("quality"), /仅支持本地动作/);
    await assert.rejects(callback.call(null), { code: "configuration" });
    assert(!existsSync(loaded));

    await put(root + "/jr.yaml", { exports: { actions }, deployment: { unrelated: { action: "remote" } } });
    assert.equal((await settings.resolve("quality")).values.quality, 42);
    assert.equal(await callback.call(null), 42);
    assert(existsSync(loaded));
  }
});

test("依赖的具名动作和默认动作都须检查提供方声明的部署", async t => {
  const { createSettings, bindSettingsCallback } = await import("../../plugins/settings/index.ts");
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  await put("global/jr.yaml", { plugins: { lib: "../provider/jr.yaml" } });
  const provider = { defaultAction: "pick", exports: { actions: { pick: "./pick.mjs" } } };
  const loaded = file("provider/loaded");
  await put("provider/pick.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("./loaded", import.meta.url), "");
    export default () => 42;`);
  await put("provider/jr.yaml", { ...provider, deployment: { pick: { action: "remote" } } });
  await put("home/.config/jr/settings/fixture/settings.yaml", "quality: {$lib.pick: null}");
  await put("home/.config/jr/settings/.providers.yaml", { providers: { route: {
    use: "action", with: { action: "lib" }, allow: [{ plugin: "fixture", profile: "default", field: "via" }],
  } } });
  const settings = createSettings({ id: "fixture", fields: { quality: 80 } }, context);
  const callback = bindSettingsCallback({ plugin: "fixture", field: "via", from: "route" }, context);
  await assert.rejects(settings.resolve(), /仅支持本地动作.*pick/);
  await assert.rejects(callback.call(null), { code: "configuration" });
  assert(!existsSync(loaded));
  await put("provider/jr.yaml", provider);
  assert.equal((await settings.resolve()).values.quality, 42);
  assert.equal(await callback.call(null), 42);
  assert(existsSync(loaded));
});
