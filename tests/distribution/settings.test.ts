import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { rename } from "node:fs/promises";
import { test } from "node:test";
import { descriptionBlock } from "../../plugins/build/descriptions.ts";
import { build } from "../../plugins/build/index.ts";
import { readSettingsDeclaration } from "../../plugins/declarations/settings.ts";
import { findSettings, listSettings } from "../../plugins/settings/discovery.ts";
import { manageProject } from "../../src/install.ts";
import { readProjectDefinition } from "../../src/manifest.ts";
import type { Json } from "../../src/model.ts";
import { commandTree } from "../../src/project.ts";
import { projectWorkspace } from "../support/workspace.ts";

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
  const ordinary = source({ examples: [{ caption: "credentials" }] });
  assert.deepEqual(readSettingsDeclaration(ordinary), ordinary.value);
  const forbidden: Record<string, Json>[] = [
    { examples: [{ credentials: marker }] },
    { allOf: [{ properties: { credentials: { default: marker } } }] },
    { if: { required: ["caption"] }, then: { properties: { credentials: { examples: [marker] } } } },
  ];
  for (const rules of forbidden) {
    assert.throws(() => readSettingsDeclaration(source(rules)), credentialError, "应拒绝凭据声明：" + Object.keys(rules));
  }
});

test("发行锁保留脚本设置，已改挂的结构化入口只认制品内同版提供方的声明", async t => {
  const { file, put } = await projectWorkspace(t);
  const settings = { id: "tool", fields: { language: "zh" } };
  const schema = { properties: { quality: { type: "integer", default: 83 } } };
  const author = { name: "tool", version: "3.0.0", settings };
  await put("image/jr.yaml", {
    version: "1.2.3", settings: { id: "@fixture/image", schema: "./schema.json" },
    exports: { cli: { image: { call: "./image.mjs" } } },
  });
  await put("image/schema.json", schema);
  const project = await readProjectDefinition(await put("author/jr.yaml", {
    ...author, plugins: { lib: "../image/jr.yaml" }, exports: { cli: { draw: "lib#cli/image" } },
  }));
  const entry = await commandTree(project, "draw");
  assert(entry.settings);
  const draw = { ...entry, settings: readSettingsDeclaration(entry.settings) };
  const script = 'throw new Error("不得运行制品");';
  const block = descriptionBlock(project, draw, new Map([["draw", draw]]), [], new Map());
  const artifacts = { "draw.mjs": script + block.toString(), "tool.mjs": script };
  for (const [name, data] of Object.entries(artifacts)) await put("release/" + name, data);
  const exports = { cli: { draw: "draw.mjs", tool: "tool.mjs" } };
  await put("release/jr.yaml", {
    ...author, exports, artifacts: { default: Object.fromEntries(Object.entries(artifacts).map(([url, data]) =>
      [url, { url, sha256: hash("sha256", data) }])) },
  });
  const app = await put("app/jr.yaml", { plugins: { lib: "../release/jr.yaml" } });
  await manageProject("install", {}, app);
  await rename(file("image"), file("retired"));
  await rename(file("release"), file("offline"));
  assert.deepEqual(await listSettings(file("app")), [
    { name: "lib.draw", id: "@fixture/image", version: "1.2.3" },
    { name: "lib.tool", id: "tool", version: "3.0.0" },
  ]);
  assert.deepEqual(await findSettings("lib.draw", file("app")), { id: "@fixture/image", schema });
  assert.deepEqual(await findSettings("lib.tool", file("app")), settings);
  await put("offline/jr.yaml", { ...author, version: "4.0.0", exports });
  await assert.rejects(findSettings("draw", file("offline")), /制品版本/);
});
