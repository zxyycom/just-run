import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compile } from "@just-run/build/compile";
import { buildAuthor } from "../../plugins/build/author.ts";
import { build } from "../../plugins/build/index.ts";
import { invocation } from "../../plugins/cli/invocation.ts";
import { readSettingsDeclaration } from "../../plugins/declarations/settings.ts";
import { findSettings, listSettings, sharedSettingsDeclarations } from "../../plugins/manager/settings-discovery.ts";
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
  const cli = { image: { call: "./image.mjs" } };
  const direct = { id: "image", fields: { credentials: { secret: true, default: marker } } };
  const provider = await put("provider/jr.yaml", { settings: direct, exports: { cli } });
  await assert.rejects(build({ file: provider, args: [out] }), credentialError);
  if (existsSync(out)) assert.deepEqual(readdirSync(out), []);

  const external = { id: "image", secrets: ["credentials"], schema: "./schema.json" };
  await put("provider/jr.yaml", { settings: external, exports: { cli } });
  await assert.rejects(build({ file: app, args: [out] }), credentialError);
  if (existsSync(out)) assert.deepEqual(readdirSync(out), []);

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
    { allOf: [{ patternProperties: { "^cred": { examples: [marker] } } }] },
    { allOf: [{ properties: { caption: {} }, additionalProperties: { default: marker } }] },
    { if: { required: ["caption"] }, then: { properties: { credentials: { examples: [marker] } } } },
  ];
  for (const rules of forbidden) {
    assert.throws(() => readSettingsDeclaration(source(rules)), credentialError, "应拒绝凭据声明：" + Object.keys(rules));
  }
});

test("移开发行源后同一声明的两个挂载合并，同名同版同内容的另一来源仍阻止写入", async t => {
  const { path, file, home, put } = await projectWorkspace(t);
  const schema = { properties: { quality: { type: "integer", default: 83 } } };
  const script = 'throw new Error("不得加载业务入口"); export default () => null;';
  for (const dir of ["left/kit", "right/kit"]) {
    await put(dir + "/jr.yaml", {
      name: "image", version: "1.2.3", settings: { id: "image", schema: "./schema.json" },
      exports: { cli: { image: { call: "./image.mjs" } } },
    });
    await put(dir + "/schema.json", schema);
    await put(dir + "/image.mjs", script);
  }
  const settings = { id: "tool", fields: { language: "zh" } };
  await put("author/tool.mjs", script);
  const project = await put("author/jr.yaml", {
    name: "tool", version: "3.0.0", description: "设置来源", settings,
    plugins: { left: "../left/kit/jr.yaml", again: "../left/kit/jr.yaml", right: "../right/kit/jr.yaml" },
    exports: { cli: {
      first: "left#cli/image", repeat: "again#cli/image", second: "right#cli/image", own: { call: "./tool.mjs" },
    } },
  });
  await buildAuthor(project, file("out"), file("release"));
  const source = "../release/jr.yaml";
  const global = await put("home/jr.yaml", { plugins: { lib: source } });
  await manageDependencies("install", {});
  for (const name of ["left", "right", "author", "out", "release"]) await rename(file(name), file(name + "-offline"));

  const installed = (await selectDependency(global, "lib", source)).file;
  await invocation.run({ file: undefined }, async () => {
    const rows = await listSettings();
    assert.deepEqual(new Set(rows.map(({ id, version, names }) => ({ id, version, names: new Set(names) }))), new Set([
      { id: "tool", version: "3.0.0", names: new Set(["lib", "own"]) },
      { id: "image", version: "1.2.3", names: new Set(["first", "repeat"]) },
      { id: "image", version: "1.2.3", names: new Set(["second"]) },
    ]));
    assert.equal(rows.find(row => row.id === "tool")?.source, installed);
    const images = rows.filter(row => row.id === "image");
    assert.notEqual(images[0].source, images[1].source);
    const data = await readFile(join(dirname(installed), "first.mjs"), "utf8");
    assert(!data.includes(path) && !data.includes(JSON.stringify(path).slice(1, -1)), "制品不能携带作者的绝对路径");
    assert.deepEqual(await findSettings("own"), settings);
    const declarations = await sharedSettingsDeclarations();
    assert.deepEqual(declarations.filter(item => item.id === "image"), [{ id: "image", schema }, { id: "image", schema }]);
    await assert.rejects(findSettings("image"), /不唯一/);
  });

  const cli = spawnSync(process.execPath, [
    sourceLauncher, "settings", "set", "first", "quality", "90", "--scope", "directory",
  ], {
    cwd: path, encoding: "utf8", timeout: 15_000, windowsHide: true,
    env: { ...process.env, JR_INVOKED_AS: "global-jr", JR_HOME: home, HOME: file("user"), USERPROFILE: file("user") },
  });
  if (cli.error) throw cli.error;
  assert.equal(cli.status, 1, cli.stderr);
  assert.equal(cli.stdout, "");
  assert.match(cli.stderr, /同一 settings.id/);
  assert(!existsSync(file(".jr-settings")));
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
