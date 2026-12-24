import assert from "node:assert/strict";
import { chmod, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createSettings } from "../../plugins/settings/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const image = {
  id: "@fixture/image",
  fields: {
    quality: { type: "integer", minimum: 1, maximum: 100, description: "图片质量", default: 80 },
    format: { type: "string", examples: ["webp"] },
    credentials: { secret: true },
  },
};

function safeError(reason: RegExp) {
  return (error: unknown) => {
    assert(error instanceof Error);
    assert.match(error.message, reason);
    assert.doesNotMatch(error.message, /PRIVATE_MARKER/);
    assert.equal(error.cause, undefined);
    return true;
  };
}

test("只读不落盘；初始化仅提示本层字段，编辑器副本不参与运行时校验", async t => {
  const { file } = await projectWorkspace(t);
  const home = file("user");
  const settings = createSettings(image, { home, cwd: home, env: {} });
  const defaults = { values: { quality: 80 }, sources: { quality: "default" } };
  assert.deepEqual(await settings.resolve(), defaults);
  await settings.check("user");
  await settings.check();
  const schema = settings.schema("directory");
  await assert.rejects(readdir(home), { code: "ENOENT" });
  const result = await settings.init("directory");
  assert.equal(result.file, join(home, ".jr-settings/@fixture/image/settings.yaml"));
  assert.deepEqual(JSON.parse(await readFile(result.schemaFile, "utf8")), schema);
  const text = await readFile(result.file, "utf8");
  assert(text.startsWith("# yaml-language-server: $schema=./settings.schema.json\n"));
  assert.match(text, /图片质量.*100/);
  assert.match(text, /^# quality: 80$/m);
  assert.match(text, /# format: "webp"/);
  assert.doesNotMatch(text, /credentials/);
  assert.deepEqual(await settings.resolve(), defaults);
  await writeFile(result.schemaFile, "{}");
  await assert.rejects(settings.init("directory"), /已存在/);
  await assert.rejects(settings.set("directory", "quality", "101"), /quality/);
  assert.equal(await readFile(result.schemaFile, "utf8"), "{}");
  assert.equal(await readFile(result.file, "utf8"), text);
});

test("全局、用户、调用目录和插件分别隔离，离开当前目录不查父目录", async t => {
  const { file } = await projectWorkspace(t);
  const home = file("user");
  const context = { home, cwd: home, env: {} };
  const settings = createSettings(image, context);
  const global = await settings.set("global", "quality", "85");
  assert.equal(global.file, join(home, ".jr/settings/@fixture/image/settings.yaml"));
  const original = await readFile(global.file, "utf8");
  assert.deepEqual(await settings.resolve(), { values: { quality: 85 }, sources: { quality: "global" } });
  const other = createSettings(image, { ...context, jrHome: file("other") });
  assert.equal((await other.resolve()).values.quality, 80);
  const user = await settings.set("user", "quality", "90");
  assert.equal(user.file, join(home, ".config/jr/settings/@fixture/image/settings.yaml"));
  assert.deepEqual(await other.resolve(), { values: { quality: 90 }, sources: { quality: "user" } });
  await settings.set("directory", "quality", "75");
  assert.equal(await readFile(global.file, "utf8"), original);
  assert.equal((await settings.resolve({ quality: 70 })).values.quality, 70);
  assert.deepEqual(await settings.resolve(), { values: { quality: 75 }, sources: { quality: "directory" } });
  assert.equal((await createSettings(image, { ...context, cwd: join(home, "child") }).resolve()).values.quality, 90);
  await writeFile(user.file, "quality: [PRIVATE_MARKER");
  await settings.check("directory");
  await assert.rejects(settings.resolve(), safeError(/settings\.yaml.*YAML/));
  assert.equal((await createSettings({ ...image, id: "@other/image" }, context).resolve()).values.quality, 80);
});

test("相对 JR_HOME 以调用目录为准，组合标量越界不能覆盖已有值", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const file = await put("local/settings/image/settings.yaml", "quality: 90\n");
  const settings = createSettings({
    id: "image", fields: { quality: { allOf: [{ type: "integer", maximum: 100 }] } },
  }, { cwd: path, home, env: { JR_HOME: "./local" } });
  assert.deepEqual(await settings.resolve(), { values: { quality: 90 }, sources: { quality: "global" } });
  await assert.rejects(settings.set("global", "quality", "101"), /quality/);
  assert.equal(await readFile(file, "utf8"), "quality: 90\n");
});

test("指定 profile 不混入普通设置或其他 profile；缺失和非法内容均不回退", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const context = { cwd: path, home, env: {} };
  const normal = createSettings(image, context);
  const named = createSettings(image, { ...context, profile: "work" });
  await normal.set("directory", "quality", "90");
  await put(".jr-settings/@fixture/image/profiles/other.yaml", "quality: 72\n");
  await assert.rejects(named.resolve(), /profile/);
  const { file, schemaFile } = await named.init("user");
  assert.equal(file, join(home, ".config/jr/settings/@fixture/image/profiles/work.yaml"));
  assert.equal(schemaFile, join(dirname(file), "work.schema.json"));
  assert.match(await readFile(file, "utf8"), /\$schema=\.\/work\.schema\.json/);
  assert.equal((await named.resolve()).values.quality, 80);
  await named.set("user", "quality", "84");
  assert.equal((await named.resolve()).values.quality, 84);
  await assert.rejects(named.check("directory"), /profile/);
  await writeFile(file, "null\n");
  await assert.rejects(named.resolve(), /字段对象/);
  assert.equal((await normal.resolve()).values.quality, 90);
  for (const profile of ["", "../escape", "a\\b", "NUL"]) {
    assert.throws(() => createSettings(image, { ...context, profile }), /profile/);
  }
});

test("set 只改目标节点，保留行尾、注释和其他字段的原文；无效写入不暴露输入", async t => {
  const { path, home } = await projectWorkspace(t);
  const settings = createSettings(image, { home, cwd: path, env: {} });
  const { file } = await settings.init("user");
  const original = "# note\r\nformat:  'jpg' # keep\r\nquality: 80 # quality\r\n";
  await writeFile(file, original);
  await settings.set("user", "quality", "90");
  const expected = original.replace("80", "90");
  assert.equal(await readFile(file, "utf8"), expected);
  await assert.rejects(settings.set("user", "credentials", "PRIVATE_MARKER"), safeError(/credentials/));
  assert.equal(await readFile(file, "utf8"), expected);
  await writeFile(file, "{quality: 85} # keep\n");
  await settings.set("user", "format", "true");
  assert.deepEqual((await settings.resolve()).values, { quality: 85, format: "true" });
  assert.match(await readFile(file, "utf8"), /# keep/);
});

test("动作形状按普通数据保存；替换对象会丢失内部注释时请用户手动编辑", async t => {
  const { path, home } = await projectWorkspace(t);
  const settings = createSettings({ id: "data", fields: { options: { type: "object" } } },
    { home, cwd: path, env: {} });
  const options = { $ref: "./absent", $merge: ["$run"] };
  const { file } = await settings.set("user", "options", JSON.stringify(options));
  assert.deepEqual((await settings.resolve()).values, { options });
  const text = "options:\n  width: 800 # keep";
  await writeFile(file, text);
  await assert.rejects(settings.set("user", "options", "{}"), /edit/);
  assert.equal(await readFile(file, "utf8"), text);
});

test("任一目标已存在时 init 不改写、不留下另一份；拒绝目录和文件链接", async t => {
  const { path, home, put, file } = await projectWorkspace(t);
  const settings = createSettings(image, { cwd: path, home, env: {} });
  const existing = await put(".jr-settings/@fixture/image/settings.schema.json", "old");
  await assert.rejects(settings.init("directory"), /已存在/);
  assert.deepEqual(await readdir(dirname(existing)), ["settings.schema.json"]);
  assert.equal(await readFile(existing, "utf8"), "old");
  const { file: yaml } = await settings.set("global", "quality", "88");
  const original = await readFile(yaml, "utf8");
  await assert.rejects(settings.init("global"), /已存在/);
  assert.deepEqual(await readdir(dirname(yaml)), ["settings.yaml"]);
  assert.equal(await readFile(yaml, "utf8"), original);
  await symlink(dirname(yaml), file("user"), "junction");
  const linked = createSettings(image, { cwd: path, home: file("user"), env: {} });
  await assert.rejects(linked.init("user"), /链接/);
  if (process.platform !== "win32") {
    await symlink(yaml, join(dirname(existing), "settings.yaml"));
    await assert.rejects(settings.resolve(), /链接/);
    await assert.rejects(settings.set("directory", "quality", "98"), /链接/);
    assert.equal(await readFile(yaml, "utf8"), original);
  }
});

test("模拟编辑器：取消、失败、校验失败、冲突均不覆盖；可删除覆盖", { skip: process.platform === "win32" }, async t => {
  const { path, home, put, cleanup } = await projectWorkspace(t);
  const settings = createSettings(image, { cwd: path, home, env: { VISUAL: "not-the-editor" } });
  const { file } = await settings.set("directory", "quality", "75");
  const original = await readFile(file, "utf8");
  const prior = process.env.VISUAL;
  cleanup.defer(() => {
    if (prior === undefined) delete process.env.VISUAL;
    else process.env.VISUAL = prior;
  });
  process.env.VISUAL = "editor --flag";
  await assert.rejects(settings.edit("directory"), /VISUAL/);
  async function edit(body: string) {
    const script = await put("fake editor.mjs", "#!/usr/bin/env node\nimport {writeFileSync as write} from 'node:fs';\n" +
      "const draft = process.argv[2];\n" + body);
    await chmod(script, 0o700);
    process.env.VISUAL = script;
    return settings.edit("directory");
  }
  assert.equal((await edit("")).changed, false);
  assert.equal(await readFile(file, "utf8"), original);
  await assert.rejects(edit("write(draft, 'quality: 60'); write(new URL('failed', import.meta.url), '1'); process.exit(1)"),
    /编辑器/);
  assert.equal(await readFile(join(path, "failed"), "utf8"), "1");
  assert.equal(await readFile(file, "utf8"), original);
  await assert.rejects(edit("write(draft, 'quality: 101')"), /quality/);
  assert.equal(await readFile(file, "utf8"), original);
  await assert.rejects(edit("write(" + JSON.stringify(file) + ", 'quality: 72'); write(draft, 'quality: 70')"), /已被修改/);
  assert.equal(await readFile(file, "utf8"), "quality: 72");
  assert.equal((await edit("write(draft, '# reset')")).changed, true);
  assert.deepEqual(await settings.resolve(), { values: { quality: 80 }, sources: { quality: "default" } });
  assert.deepEqual(await readdir(dirname(file)), ["settings.yaml"]);
});
