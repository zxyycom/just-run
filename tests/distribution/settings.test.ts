import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "@just-run/build/compile";
import { build, publish } from "../../plugins/build/index.ts";
import { invocation } from "../../plugins/cli/invocation.ts";
import { readSettingsDeclaration } from "../../plugins/declarations/settings.ts";
import { findSettings, listSettings } from "../../plugins/manager/settings-discovery.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import type { Json } from "../../plugins/contracts/model.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("Settings 显式入口打包时连延迟导入也不依赖 Local 或 Execution", async t => {
  const { file } = await projectWorkspace(t);
  const entry = fileURLToPath(import.meta.resolve("@just-run/settings/explicit"));
  // 把两包及子路径标为外置，构建报告也能暴露未执行分支里的依赖。
  const report = await compile(dirname(entry), entry, file("explicit.mjs"), entry, "library",
    ["@just-run/local", "@just-run/execution"]);
  assert.deepEqual([...report.external], []);
});

test("直接构建和改挂构建都拒绝凭据默认值或示例，不输出制品、不回显原文", async t => {
  const { put, file } = await projectWorkspace(t);
  const marker = "PRIVATE_MARKER";
  function credentialError(error: unknown) {
    assert(error instanceof Error);
    assert.match(error.message, /凭据/);
    assert(!error.message.includes(marker));
    assert.equal(error.cause, undefined);
    return true;
  }
  await put("provider/image.mjs", "export default () => null;");
  await put("provider/schema.json", {
    properties: { credentials: { $ref: "#/$defs/ref" } },
    $defs: { ref: { type: "object", properties: { from: { type: "string", examples: [marker] } } } },
  });
  const app = await put("app/jr.yaml", {
    plugins: { lib: "../provider/jr.yaml" }, exports: { cli: { draw: "lib#cli/image" } },
  });
  const out = file("out");
  for (const settings of [
    { id: "image", fields: { credentials: { secret: true, default: marker } } },
    { id: "image", secrets: ["credentials"], schema: "./schema.json" },
  ]) {
    const provider = await put("provider/jr.yaml", { settings, exports: { cli: { image: { call: "./image.mjs" } } } });
    for (const manifest of [provider, app]) {
      await assert.rejects(build({ file: manifest, args: [out] }), credentialError);
      if (existsSync(out)) assert.deepEqual(readdirSync(out), []);
    }
  }
  // 分支仍约束同一个根对象；不能只检查顶层 properties，也不能按文本匹配字段名。
  const properties = { credentials: {}, caption: { type: "string" } };
  const source = (rules: Record<string, Json>) => ({
    version: "local", value: { id: "image", secrets: ["credentials"], schema: { properties, ...rules } },
  });
  const ordinary = source({ examples: [{ caption: "credentials" }],
    allOf: [{ patternProperties: { "^cap": { examples: ["caption"] } } }] });
  assert.deepEqual(readSettingsDeclaration(ordinary), ordinary.value);
  const forbidden: Record<string, Json>[] = [
    { examples: [{ credentials: marker }] },
    { allOf: [{ properties: { credentials: { default: marker } } }] },
    { allOf: [{ patternProperties: { "^cred": { examples: [marker] } } }] },
    { allOf: [{ properties: { caption: {} }, additionalProperties: { default: marker } }] },
    { if: { required: ["caption"] }, then: { properties: { credentials: { examples: [marker] } } } },
  ];
  for (const rules of forbidden) {
    assert.throws(() => readSettingsDeclaration(source(rules)), credentialError, "应拒绝凭据声明：" + Object.keys(rules));
  }
});

test("真实构建与发行锁保留仅动作、脚本、自有命令及改挂命令的设置", async t => {
  const { path, file, put } = await projectWorkspace(t);
  const settings = { id: "tool", fields: { language: "zh" } };
  const schema = { properties: { quality: { type: "integer", default: 83 } } };
  const author = { name: "tool", version: "3.0.0", description: "Settings release fixture", settings };
  await put("image/jr.yaml", {
    version: "1.2.3", settings: { id: "@fixture/image", schema: "./schema.json" },
    exports: { cli: { image: { call: "./image.mjs" } } },
  });
  await put("image/schema.json", schema);
  const script = 'throw new Error("不得加载业务入口"); export default () => null;';
  await put("image/image.mjs", script);
  await put("author/tool.mjs", script);
  const project = await put("author/jr.yaml", {
    ...author, plugins: { lib: "../image/jr.yaml", again: "../image/jr.yaml" },
    exports: { cli: { draw: "lib#cli/image", repeat: "again#cli/image", tool: "./tool.mjs", own: { call: "./tool.mjs" } } },
  });
  await build({ file: project, args: [file("out")] });
  await publish({ file: project, args: [file("out"), file("release")] });

  const action = { id: "action-kit", fields: { python: { type: "string", shared: true } } };
  const actionProject = await put("action/jr.yaml", {
    name: "action-kit", version: "2.0.0", description: "Action-only release fixture", settings: action,
    exports: { actions: { scale: "./scale.mjs" } },
  });
  await put("action/scale.mjs", script);
  await build({ file: actionProject, args: [file("action-out")] });
  await publish({ file: actionProject, args: [file("action-out"), file("action-release")] });

  const plugins = { lib: "../release/jr.yaml", action: "../action-release/jr.yaml" };
  const app = await put("app/jr.yaml", { plugins });
  await manageDependencies("install", {}, app);
  const home = await put("home/jr.yaml", { plugins });
  await manageDependencies("install", {}, home);
  await put("through/jr.yaml", { plugins: { bridge: "../app/jr.yaml" } });
  for (const name of ["image", "author", "action", "release", "action-release"]) {
    await rename(file(name), file(name + "-offline"));
  }
  const toolFile = (await selectDependency(app, "lib", plugins.lib)).file;
  const actionFile = (await selectDependency(app, "action", plugins.action)).file;
  const rows = await listSettings(file("app"));
  assert.deepEqual(new Set(rows.map(({ id, version, names }) => ({ id, version, names: new Set(names) }))), new Set([
    { id: "tool", version: "3.0.0", names: new Set(["lib"]) },
    { id: "action-kit", version: "2.0.0", names: new Set(["action"]) },
  ]));
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.id === settings.id)?.source, toolFile);
  assert.equal(rows.find(row => row.id === action.id)?.source, actionFile);
  for (const name of ["draw", "repeat"]) {
    const data = await readFile(join(dirname(toolFile), name + ".mjs"), "utf8");
    assert(!data.includes(path) && !data.includes(JSON.stringify(path).slice(1, -1)), "制品不携带现场的绝对路径");
  }
  for (const target of ["@fixture/image", "lib.draw", "lib.repeat", "lib.tool", "lib.own"]) {
    await assert.rejects(findSettings(target, file("app")), /未发现该设置/);
  }
  for (const target of ["tool", "lib"]) {
    assert.deepEqual(await findSettings(target, file("app")), settings);
  }
  assert.deepEqual(await findSettings(action.id, file("app")), action);
  assert.deepEqual(await listSettings(file("through")), []);
  await assert.rejects(findSettings(action.id, file("through")), /未发现该设置/);
  await invocation.run({ file: undefined }, async () => {
    const tools = await listSettings();
    assert.deepEqual(tools.map(({ id, names }) => [id, names]), [
      ["tool", ["lib", "tool", "own"]], ["action-kit", ["action"]], ["@fixture/image", ["draw", "repeat"]],
    ]);
    assert(["draw", "repeat"].some(name => join(dirname(toolFile), name + ".mjs") ===
      tools.find(row => row.id === "@fixture/image")?.source));
    for (const target of ["@fixture/image", "draw", "repeat"]) {
      assert.deepEqual(await findSettings(target), { id: "@fixture/image", schema });
    }
    assert.deepEqual(await findSettings("own"), settings);
    assert.deepEqual(await findSettings("action-kit"), action);
  });
  await put("release-offline/jr.yaml", {
    ...author, version: "4.0.0", exports: { cli: { draw: "./3.0.0/draw.mjs" } },
  });
  await assert.rejects(findSettings("draw", file("release-offline")), /制品版本/);
});

test("两个内容相同但来源不同的内联声明保留冲突，发行后的写入不落盘", async t => {
  const { file, home, put } = await projectWorkspace(t);
  const settings = { id: "same", fields: { value: "original" } };
  for (const dir of ["left/kit", "right/kit"]) {
    await put(dir + "/jr.yaml", {
      version: "1.2.3", settings,
      exports: { cli: { tool: { call: "./tool.mjs" } } },
    });
    await put(dir + "/tool.mjs", 'throw new Error("不得加载"); export default () => null;');
  }
  const project = await put("author/jr.yaml", {
    name: "conflict", version: "3.0.0", description: "Same-ID fixture",
    plugins: { left: "../left/kit/jr.yaml", right: "../right/kit/jr.yaml" },
    exports: { cli: { first: "left#cli/tool", second: "right#cli/tool" } },
  });
  await build({ file: project, args: [file("out")] });
  await publish({ file: project, args: [file("out"), file("release")] });
  const app = await put("app/jr.yaml", { plugins: { lib: "../release/jr.yaml" } });
  await manageDependencies("install", {}, app);
  for (const dir of ["left", "right", "author", "release"]) await rename(file(dir), file(dir + "-offline"));
  const directory = dirname((await selectDependency(app, "lib", "../release/jr.yaml")).file);
  const rows = await listSettings(directory);
  assert.deepEqual(rows.map(({ id, names }) => [id, names]), [["same", ["first"]], ["same", ["second"]]]);
  assert.notEqual(rows[0].source, rows[1].source);
  await assert.rejects(findSettings(settings.id, directory), /不唯一/);
  const cli = spawnSync(process.execPath, [
    sourceLauncher, "settings", "set", "first",
    "value", "changed", "--in", directory, "--scope", "directory",
  ], {
    cwd: file("app"), encoding: "utf8", timeout: 15_000, windowsHide: true,
    env: { ...process.env, JR_INVOKED_AS: "global-jr", JR_HOME: home, HOME: file("user"), USERPROFILE: file("user") },
  });
  if (cli.error) throw cli.error;
  assert.equal(cli.status, 1, cli.stderr);
  assert.equal(cli.stdout, "");
  assert.match(cli.stderr, /同一 settings.id/);
  assert(!existsSync(file("app/.jr-settings")));
});

test("自建命令和仍使用外置 Schema 的来源清单只登记同一设置", async t => {
  const { file, put } = await projectWorkspace(t);
  const schema = { properties: { value: { type: "integer", default: 83 } } };
  const settings = { id: "kit", schema: "./schema.json" };
  const owner = { name: "kit", version: "1.2.3", settings };
  const manifest = await put("kit/jr.yaml", { ...owner, exports: { cli: { one: { call: "./tool.mjs" } } } });
  await put("kit/tool.mjs", 'throw new Error("不得加载"); export default () => null;');
  await put("kit/schema.json", schema);
  await build({ file: manifest, args: [file("kit/out")] });
  await put("kit/jr.yaml", { ...owner, exports: { cli: { one: "./out/one.mjs" } } });
  assert.deepEqual(await findSettings("one", file("kit")), { id: settings.id, schema });
  assert.deepEqual((await listSettings(file("kit"))).map(({ id, names }) => ({ id, names })), [
    { id: settings.id, names: ["one"] },
  ]);

  // 项目名称、版本和设置内容相同，仍不能把别处的制品算作本清单的来源。
  await put("other/jr.yaml", { ...owner, settings: { id: settings.id, schema }, exports: { cli: { one: "../kit/out/one.mjs" } } });
  assert.equal((await listSettings(file("other"))).filter(row => row.id === settings.id).length, 2);
  await assert.rejects(findSettings("one", file("other")), /同一 settings.id/);
});

test("从管理清单构建设置命令，脱离源码仍能发现仅动作插件", async t => {
  const { file, put } = await projectWorkspace(t);
  const settings = { id: "action-only", fields: { quality: 80 } };
  await put("app/jr.yaml", { plugins: { kit: "../kit/jr.yaml" } });
  await put("kit/jr.yaml", { settings, exports: { actions: { scale: "./never.mjs" } } });
  await build({ file: join(import.meta.dirname, "../../plugins/manager/settings.yaml"), args: [file("out")] });
  // 只允许读取测试现场，防止制品悄悄依赖作者源码或相邻 Manager 目录。
  const result = spawnSync(process.execPath, ["--permission", "--allow-fs-read=" + file(""), file("out/settings.mjs"), "list"], {
    cwd: file("app"), encoding: "utf8", timeout: 15_000, windowsHide: true,
    env: { ...process.env, NODE_OPTIONS: undefined, HOME: file("home"), USERPROFILE: file("home"), JR_HOME: file("global") },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    { id: settings.id, version: "local", source: file("kit/jr.yaml"), names: ["kit"] },
  ]);
});
