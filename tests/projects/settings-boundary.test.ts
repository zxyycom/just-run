import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, symlink } from "node:fs/promises";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import manifest from "../../plugins/settings/package.json" with { type: "json" };
import { projectWorkspace } from "../support/workspace.ts";

test("按包名独立校验声明、读取分层和自定义默认值；主入口没有执行端时不能退回默认值", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const jrHome = file("global");
  const modules = file("node_modules");
  await mkdir(join(modules, "@just-run"), { recursive: true });
  // 逐项补齐依赖，不借用作者仓库、上层 node_modules 或相邻目录布局。
  async function install(name: string) {
    const target = join(modules, name);
    if (name === "ajv" || name === "yaml") {
      const source = dirname(fileURLToPath(import.meta.resolve(name + "/package.json")));
      await symlink(source, target, "junction");
      return;
    }
    assert.ok(["@just-run/settings", "@just-run/contracts", "@just-run/schema", "@just-run/dsl", "@just-run/paths"].includes(name), name);
    const source = join(import.meta.dirname, "../../plugins", basename(name));
    const copy = file("source-" + basename(name));
    await cp(source, copy, {
      recursive: true,
      filter: item => item === source || basename(item) === "package.json" || item.endsWith(".ts")
        && (name !== "@just-run/dsl" || ["yaml.ts", "document-value.ts"].includes(basename(item)))
        && (name !== manifest.name || basename(item) !== "editor.ts"),
    });
    await symlink(copy, target, "junction");
  }
  async function consume(body: string) {
    const script = await put("consumer.mjs", `
      import assert from "node:assert/strict";
      const declaration = { id: "@demo/image", fields: {
        quality: { type: "integer", maximum: 100 }, format: { type: "string", shared: true }, token: { secret: true },
      } };
      ${body}
    `);
    const result = spawnSync(process.execPath, [script], {
      cwd: path, encoding: "utf8", timeout: 15_000, windowsHide: true,
      env: { HOME: home, USERPROFILE: home, JR_HOME: jrHome, SystemRoot: process.env.SystemRoot },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
  }
  for (const name of [manifest.name, ...Object.keys(manifest.dependencies)]) {
    if (name !== "yaml" && name !== "@just-run/dsl") await install(name);
  }
  await consume(`
    import { registerHooks } from "node:module";
    const blocked = [import.meta.resolve("@just-run/contracts"), import.meta.resolve("@just-run/contracts/slots")];
    registerHooks({ load(url, context, next) {
      assert(!blocked.includes(url), "校验声明不应加载 " + url);
      return next(url, context);
    } });
    const { validateSettingsDeclaration } = await import("@just-run/settings/schema");
    for (const id of ["@lab/stamp", "a".repeat(214)]) {
      validateSettingsDeclaration({ ...declaration, id });
    }
    for (const id of ["../stamp", "stamp@1", "trailing.", "@lab/CON.txt", "a".repeat(215)]) {
      assert.throws(() => validateSettingsDeclaration({ ...declaration, id }), /settings\\.id/, id);
    }
  `);

  await install("yaml");
  await install("@just-run/dsl");
  await put("global/settings/@demo/image/settings.jr/policy.yaml", {
    provides: ["quality"], defs: { input: { n: 84 } }, run: { $defaults: { $ref: "#/defs/input" } },
  });
  await consume(`
    import { createSettings, createSharedSettings } from "@just-run/settings/layers";
    let calls = 0;
    const settings = createSettings(declaration, {}, {
      quality: async () => ++calls === 1 ? 101 : 85,
      format: () => "avif",
    });
    assert.throws(() => createSettings(declaration, {}, { token: () => "no" }), /凭据/);
    assert.throws(() => createSettings(declaration, {}, { unknown: () => 1 }), /声明/);
    await createSharedSettings([declaration]).set("user", "format", "png");
    await settings.set("user", "format", "webp");
    assert.deepEqual(settings.resolveSync("format"), { values: { format: "webp" }, sources: { format: "user" } });
    await settings.unset("user", "format");
    assert.deepEqual(await settings.resolve("format"), { values: { format: "png" }, sources: { format: "shared:user" } });
    assert.deepEqual(settings.inspect("quality").defaults, ["quality"]);
    assert.deepEqual(await settings.check(), { ok: false, defaults: ["quality"] });
    assert.throws(() => settings.resolveSync("quality"), /异步/);
    assert.deepEqual((await settings.resolve("quality", { quality: 0 })).values, { quality: 0 });
    assert.equal(calls, 0);
    await assert.rejects(settings.resolve("quality"), /quality.*maximum/);
    assert.deepEqual(await settings.resolve("quality"), { values: { quality: 85 }, sources: { quality: "default" } });
    assert.equal(calls, 2);
    await createSharedSettings([declaration]).unset("user", "format");
    assert.equal((await settings.resolve("format")).values.format, "avif");
    assert.equal(calls, 2);
    await assert.rejects(settings.set("user", "quality", '{"$defaults":{}}'), /quality/);
  `);

  await copyFile(join(import.meta.dirname, "../../plugins/dsl/document.ts"), file("source-dsl/document.ts"));
  await consume(`
    import { createSettings } from "@just-run/settings";
    const settings = createSettings({ ...declaration, fields: { quality: 80 } });
    assert.equal(settings.inspect("quality").requests.length, 1);
    assert.deepEqual((await settings.resolve("quality", { quality: 75 })).values, { quality: 75 });
    await assert.rejects(settings.resolve("quality"), /@just-run\\/(execution|local)/);
  `);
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
  const loaded = file("loaded");
  for (const root of ["global", "provider"]) {
    const name = root === "global" ? "policy" : "lib.policy";
    if (root === "provider") await put("global/jr.yaml", { plugins: { lib: "../provider/jr.yaml" } });
    await put(root + "/policy.yaml", "run: {$double: 21}");
    await put(root + "/double.mjs", `import { writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(loaded + root)}, "");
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
    assert(!existsSync(loaded + root));

    await put(root + "/jr.yaml", { exports: { actions }, deployment: { unrelated: { action: "remote" } } });
    assert.equal((await settings.resolve("quality")).values.quality, 42);
    assert.equal(await callback.call(null), 42);
  }
});

test("依赖的具名动作和默认动作都须检查提供方声明的部署", async t => {
  const { createSettings, bindSettingsCallback } = await import("../../plugins/settings/index.ts");
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  await put("global/jr.yaml", { plugins: { lib: "../provider/jr.yaml" } });
  const provider = { defaultAction: "pick", exports: { actions: { pick: "./pick.mjs" } } };
  const loaded = file("loaded");
  await put("provider/pick.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(loaded)}, "");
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
