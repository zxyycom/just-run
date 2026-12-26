import assert from "node:assert/strict";
import { chmod, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { validator } from "../../plugins/schema/schema.ts";
import { createSettings, createSharedSettings } from "../../plugins/settings/index.ts";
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

test("受信文件的 Schema 和写入预检识别单动作，不启动动作或改变普通对象含义", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const declaration = { ...image, fields: {
    ...image.fields, options: { type: "object" }, automatic: {}, mixed: { type: ["string", "object"] },
    choice: { anyOf: [{ type: "string" }, { type: "object" }] }, nested: { type: "array" },
    closed: { type: "object", additionalProperties: false },
  } };
  const settings = createSettings(declaration, { home, cwd: path, jrHome: file("global"), env: {} });
  const expression = { $pick: {} };
  const data = { options: expression, mixed: expression, automatic: expression, choice: expression, nested: [expression] };
  const schema = settings.schema("user");
  const valid = validator(schema, "file", { warnings: false })!;
  assert(valid({ quality: expression, format: expression, ...data }));
  assert(valid({ quality: 100 }));
  assert(!valid({ quality: 101 }));
  assert(!valid({ credentials: expression }));
  assert(!validator(settings.schema("directory"), "directory", { warnings: false })!({ quality: expression }));
  const { file: yaml, schemaFile } = await settings.init("user");
  assert.deepEqual(JSON.parse(await readFile(schemaFile, "utf8")), schema);
  assert.match(await readFile(yaml, "utf8"), /图片质量.*100/);
  await writeFile(yaml, JSON.stringify(data));
  await assert.rejects(settings.set("user", "closed", JSON.stringify(expression)), /closed/);
  await put(".jr-settings/@fixture/image/settings.yaml", { options: { child: expression } });
  assert.deepEqual((await settings.resolve()).values,
    { ...data, quality: 80, options: { ...expression, child: expression } });
  for (const quality of [{ $pick: {}, other: 1 }, { $ref: "#" }, { $merge: [] }, { $$bad: {} }, { $: {} }]) {
    assert(!valid({ quality }));
    await assert.rejects(settings.set("user", "quality", JSON.stringify(quality)), /quality/);
  }
  await assert.rejects(settings.set("user", "quality", '{"$pick":1,"$pick":2}'), /quality/);
  await settings.set("user", "format", JSON.stringify(expression));
  await settings.set("user", "quality", JSON.stringify(expression));
  await settings.unset("user", "quality");
  const requests = [{ file: yaml, provides: ["format"], load: "first" }];
  assert.deepEqual(await settings.check("user"), { ok: false, scope: "user", file: yaml, requests });
  assert.deepEqual(await settings.check(), { ok: false, requests });
  assert.throws(settings.resolveSync, /异步/);
  assert.equal(settings.inspect().values.format, undefined);
  assert.equal((await settings.resolve("format", { format: "png" })).values.format, "png");
});

test("组合约束能排除对象才按需取值，可能接受对象的分支仍按数据读取", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  const declaration = { id: "image", schema: {
    $defs: { number: { type: "integer" } },
    properties: {
      quality: { allOf: [{ maximum: 100 }, { type: "integer" }] },
      format: { anyOf: [{ enum: ["webp", "png"] }, { type: "null" }] },
      scale: { oneOf: [{ allOf: [{ $ref: "#/$defs/number" }] }, { anyOf: [{ const: "auto" }, { const: null }] }] },
      options: { allOf: [{ type: "object" }, { minProperties: 1 }] },
      mixed: { anyOf: [{ type: "integer" }, { type: "object" }] },
      unknown: { oneOf: [{ type: "string" }, { minimum: 1 }] },
      disabled: { allOf: [false] },
      blocked: { allOf: [{ type: "integer" }, { anyOf: [false, false] }] },
    },
  } };
  const settings = createSettings(declaration, context);
  const expressions = { quality: { $pick: 85 }, format: { $pick: "png" }, scale: { $pick: 2 } };
  const data = { options: { $absent: {} }, mixed: { $absent: {} }, unknown: { $absent: {} } };
  const valid = validator(settings.schema("user"), "user", { warnings: false })!;
  assert(valid({ ...expressions, ...data }));
  assert(!valid({ disabled: expressions.quality }));
  assert(!valid({ blocked: expressions.quality }));
  await assert.rejects(settings.set("user", "blocked", '{"$pick":85}'), /blocked/);
  assert(!valid({ quality: 101 }));
  const directory = validator(settings.schema("directory"), "directory", { warnings: false })!;
  for (const [name, value] of Object.entries(expressions)) assert(!directory({ [name]: value }));
  await put("home/.config/jr/settings/image/settings.yaml", { ...expressions, ...data });
  assert.deepEqual(settings.resolveSync(Object.keys(data)).values, data);
  assert.deepEqual(settings.inspect("quality").requests.map(item => item.provides), [["quality"]]);
  await put("global/jr.yaml", "exports: {actions: {pick: ./pick.mjs}}");
  await put("global/pick.mjs", "export default value => value;");
  assert.deepEqual((await settings.resolve()).values, { quality: 85, format: "png", scale: 2, ...data });
  await settings.set("user", "quality", '{"$pick":101}');
  await assert.rejects(settings.resolve("quality"), /quality.*maximum/);
});

test("组合声明按字段类型解释 set 和环境文本，不把数字形状的字符串改成数字", async t => {
  const { home, path } = await projectWorkspace(t);
  const settings = createSettings({ id: "image", fields: {
    code: { allOf: [{ type: "string" }, { minLength: 2 }] },
    option: { anyOf: [{ enum: ["false", "0"] }, { const: null }] },
    size: { allOf: [{ type: "integer" }, { type: "number" }] },
  }, env: { option: "OPTION" } }, { home, cwd: path, env: { OPTION: "false" } });
  await settings.set("user", "code", "42");
  await settings.set("user", "size", "42");
  assert.deepEqual(settings.resolveSync().values, { code: "42", option: "false", size: 42 });
  assert.deepEqual(settings.inspect().requests, []);
});

test("目录、环境、显式输入、凭据和越权字段不能启动动作；相对根不能提供动态值", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  const input = { quality: { $pick: {} } };
  const declaration = {
    id: "image", fields: { quality: 80, private: 1 }, sources: { private: ["global", "directory"] }, env: { quality: "Q" },
  };
  const settings = createSettings(declaration, context);
  await put("global/jr.yaml", "exports: {actions: {pick: ./pick.mjs}}");
  const loaded = file("loaded");
  await put("global/pick.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(loaded)}, "");
    export default () => 1;`);
  await assert.rejects(settings.resolve("quality", input), /explicit.*quality/);
  await assert.rejects(createSettings(declaration, { ...context, env: { Q: JSON.stringify(input.quality) } }).resolve(), /env.*quality/);
  const directory = await put(".jr-settings/image/settings.yaml", input);
  await assert.rejects(settings.resolve(), /directory.*quality/);
  await writeFile(directory, "{}");
  const user = await put("home/.config/jr/settings/image/settings.yaml", { ...input, private: input.quality });
  await assert.rejects(settings.resolve(), /private.*不允许/);
  await writeFile(user, JSON.stringify({ ...input, credentials: input.quality }));
  await assert.rejects(createSettings({ ...image, id: "image" }, context).resolve(), /credentials/);
  await writeFile(user, JSON.stringify(input));
  assert.throws(() => createSettings(declaration, { ...context, home: "home" }).inspect(), /user.*绝对/);
  await assert.rejects(createSettings(declaration, { ...context, jrHome: "global" }).resolve(), /JR_HOME.*绝对/);
  await settings.set("directory", "quality", "72");
  assert.deepEqual(settings.resolveSync(), { values: { quality: 72, private: 1 }, sources: { quality: "directory", private: "default" } });
  assert.equal((await settings.resolve()).values.quality, 72);
  await assert.rejects(readFile(loaded), { code: "ENOENT" });
  await settings.unset("directory", "quality");
  assert.equal((await settings.resolve()).values.quality, 1);
  assert.equal(await readFile(loaded, "utf8"), "");
});

test("只读不落盘；初始化仅提示本层字段，编辑器副本不参与运行时校验", async t => {
  const { file } = await projectWorkspace(t);
  const home = file("user");
  const settings = createSettings(image, { home, cwd: home, env: {} });
  const defaults = { values: { quality: 80 }, sources: { quality: "default" } };
  assert.deepEqual(await settings.resolve(), defaults);
  assert.deepEqual(settings.resolveSync(), defaults);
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
  assert.throws(() => settings.resolveSync(), safeError(/settings\.yaml.*YAML/));
  await assert.rejects(settings.resolve(), safeError(/settings\.yaml.*YAML/));
  assert.equal((await createSettings({ ...image, id: "@other/image" }, context).resolve()).values.quality, 80);
});

test("相对 JR_HOME 以调用目录为准，组合标量越界不能覆盖已有值", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const file = await put("local/settings/image/settings.yaml", "quality: 90\n");
  const declaration = {
    id: "image", fields: { quality: { allOf: [{ type: "integer", maximum: 100 }], shared: true }, credentials: { secret: true } },
    sources: { credentials: ["user"] },
  };
  const context = { cwd: path, home, env: { JR_HOME: "./local" } };
  const settings = createSettings(declaration, context);
  assert.deepEqual(await settings.resolve(), { values: { quality: 90 }, sources: { quality: "global" } });
  await assert.rejects(settings.set("global", "quality", "101"), /quality/);
  assert.equal(await readFile(file, "utf8"), "quality: 90\n");
  const shared = createSharedSettings([declaration], context);
  await shared.set("global", "quality", "85");
  assert.deepEqual(shared.resolveSync(), { values: { quality: 85 }, sources: { quality: "shared:global" } });
  await settings.set("global", "quality", "93");
  assert.deepEqual(settings.resolveSync(), { values: { quality: 93 }, sources: { quality: "global" } });
});

test("受限专属与共用设置拒绝从相对全局或用户根读写，仍可查看 Schema", async t => {
  const { path, home, file, put } = await projectWorkspace(t);
  const declaration = {
    id: "demo",
    fields: { python: { type: "string", shared: true }, credentials: { secret: true }, ordinary: "local" },
    sources: { python: ["global", "user", "env"] },
  };
  const credentials = { id: "demo", fields: { credentials: { secret: true }, ordinary: "local" } };
  const yaml = { dedicated: "credentials: {from: fixture}\n", shared: "python: synthetic\n" };
  for (const { scope, context, root } of [
    { scope: "global", context: { cwd: path, home, env: { JR_HOME: "./relative-global" } }, root: "relative-global/settings" },
    { scope: "user", context: { cwd: path, home: "./relative-user", jrHome: file("global"), env: {} },
      root: "relative-user/.config/jr/settings" },
  ] as const) {
    const dedicated = createSettings(credentials, context);
    const shared = createSharedSettings([declaration], context);
    const paths = { dedicated: root + "/demo/settings.yaml", shared: root + "/.shared.yaml" };
    for (const [settings, field] of [[dedicated, "credentials"], [shared, "python"]] as const) {
      assert(Object.hasOwn(settings.schema(scope).properties, field));
      await assert.rejects(settings.init(scope), /绝对路径/);
    }
    await assert.rejects(readdir(file(root)), { code: "ENOENT" });
    await put(paths.dedicated, yaml.dedicated);
    await put(paths.shared, yaml.shared);
    for (const [settings, field, value] of [
      [dedicated, "credentials", '{"from":"other"}'], [shared, "python", "other"],
    ] as const) {
      assert.throws(settings.resolveSync, /绝对路径/);
      await assert.rejects(settings.check(scope), /绝对路径/);
      await assert.rejects(settings.set(scope, field, value), /绝对路径/);
      await assert.rejects(settings.unset(scope, field), /绝对路径/);
      await assert.rejects(settings.edit(scope), /绝对路径/);
    }
    await assert.rejects(dedicated.set(scope, "ordinary", "other"), /绝对路径/);
    assert.equal(await readFile(file(paths.dedicated), "utf8"), yaml.dedicated);
    assert.equal(await readFile(file(paths.shared), "utf8"), yaml.shared);
  }

  // 路径检查必须先于文件检查；这个相对根本身不是目录。
  await put("not-a-directory", "");
  const blocked = createSettings(credentials, { cwd: path, home, jrHome: "./not-a-directory", env: {} });
  assert.throws(blocked.resolveSync, /JR_HOME须使用绝对路径/);

  // 显式绝对 JR_HOME 优先于相对环境值；相对 home 也不影响只从全局取值的契约。
  const context = { cwd: path, home: "./relative-user", jrHome: file("global"), env: { JR_HOME: "./relative-global" } };
  const globalOnly = { ...declaration, sources: { python: ["global"], credentials: ["global"], ordinary: ["global"] } };
  const shared = createSharedSettings([globalOnly], context);
  const dedicated = createSettings(globalOnly, context);
  await shared.set("global", "python", "trusted");
  await dedicated.set("global", "credentials", '{"from":"trusted"}');
  const { values, sources } = dedicated.resolveSync();
  assert.deepEqual(values, { credentials: { from: "trusted" }, python: "trusted", ordinary: "local" });
  assert.partialDeepStrictEqual(sources, { credentials: "global", python: "shared:global" });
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
  async function edit(body: string, scope: "directory" | "user" = "directory") {
    const script = await put("fake editor.mjs", "#!/usr/bin/env node\nimport {writeFileSync as write} from 'node:fs';\n" +
      "const draft = process.argv[2];\n" + body);
    await chmod(script, 0o700);
    process.env.VISUAL = script;
    return settings.edit(scope);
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
  await writeFile(file, "quality: [invalid\n");
  assert.equal((await edit("write(draft, 'quality: 82\\n')")).changed, true);
  assert.equal(settings.resolveSync().values.quality, 82);
  assert.deepEqual(await readdir(dirname(file)), ["settings.yaml"]);
  assert.equal((await edit("write(draft, 'quality: {$pick: {}}')", "user")).changed, true);
  assert.equal((await settings.check("user")).ok, false);
  await assert.rejects(edit("write(draft, 'quality: {$pick: {}, extra: 1}')", "user"), /quality/);
  assert.equal((await settings.check("user")).ok, false);
});

test("编辑共用文件可修改已声明字段，但不能增删改其他插件的字段", { skip: process.platform === "win32" }, async t => {
  const { path, home, put, cleanup } = await projectWorkspace(t);
  const settings = createSharedSettings([{ id: "demo", fields: { python: { type: "string", shared: true } } }],
    { cwd: path, home, env: {} });
  const prior = process.env.VISUAL;
  cleanup.defer(() => {
    if (prior === undefined) delete process.env.VISUAL;
    else process.env.VISUAL = prior;
  });
  const original = "foreign: 'keep' # note\npython: old # python\n";
  const file = await put(".jr-settings/.shared.yaml", original);
  async function edit(output: string) {
    const script = await put("shared editor.mjs", "#!/usr/bin/env node\nimport {writeFileSync} from 'node:fs';\n" +
      "writeFileSync(process.argv[2], " + JSON.stringify(output) + ");\n");
    await chmod(script, 0o700);
    process.env.VISUAL = script;
    return settings.edit("directory");
  }
  for (const unsafe of ["python: old\n", original.replace("'keep'", "'changed'"), original + "unknown: new\n"]) {
    await assert.rejects(edit(unsafe), /不管理的字段/);
    assert.equal(await readFile(file, "utf8"), original);
  }
  assert.deepEqual(await edit("foreign: 'keep' # note\n"), { file, changed: true });
  assert.equal(await readFile(file, "utf8"), "foreign: 'keep' # note\n");
});

test("共用按层读取并先于专属值，忽略无关键和无权层，命名配置必须有专属文件", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const declaration = { id: "demo", fields: {
    python: { type: "string", default: "default", shared: true }, local: "own",
  }, sources: { python: ["user", "directory", "explicit"] } };
  const context = { cwd: path, home, env: {} };
  await put("home/.jr/settings/.shared.yaml", "not: [invalid");
  await put("home/.config/jr/settings/.shared.yaml", "python: user\nforeign: value\nlocal: ignored\n");
  await put(".jr-settings/.shared.yaml", "python: directory\n");
  const settings = createSettings(declaration, context);
  assert.deepEqual(await settings.resolve(), {
    values: { python: "directory", local: "own" }, sources: { python: "shared:directory", local: "default" },
  });
  await settings.set("user", "python", "private");
  assert.equal((await settings.resolve()).values.python, "private");
  assert.equal((await settings.resolve({ python: "explicit" })).sources.python, "explicit");
  const named = createSettings(declaration, { ...context, profile: "work" });
  await assert.rejects(named.resolve(), /profile/);
  await named.init("user");
  assert.equal((await named.resolve()).values.python, "directory");
  const isolated = createSettings({ id: "other", fields: { python: "own" } }, context);
  assert.equal((await isolated.resolve()).values.python, "own");
});

test("自动解析跳过没有获准字段的层，只有获准的专属文件能启用命名配置", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const declaration = {
    id: "trusted", fields: { python: { type: "string", default: "local", shared: true } },
    sources: { python: ["global", "user"] },
  };
  const context = { cwd: path, home, env: {} };
  const dedicated = createSettings(declaration, context);
  const shared = createSharedSettings([declaration], context);
  await put(".jr-settings/.shared.yaml", "python: [invalid");
  await put(".jr-settings/trusted/settings.yaml", "python: [invalid");
  await put(".jr-settings/trusted/profiles/work.yaml", "python: [invalid");
  const work = createSettings(declaration, { ...context, profile: "work" });
  assert.throws(work.resolveSync, /未找到指定的 profile/);
  assert.deepEqual(shared.resolveSync(), { values: {}, sources: {} });
  assert.deepEqual(dedicated.resolveSync(), { values: { python: "local" }, sources: { python: "default" } });
  const { file, schemaFile } = await shared.init("global");
  assert.equal(file, join(home, ".jr", "settings", ".shared.yaml"));
  assert.equal(schemaFile, join(home, ".jr", "settings", ".shared.schema.json"));
  assert.doesNotMatch(await readFile(file, "utf8"), /默认|local/);
  await shared.set("global", "python", "shared");
  assert.deepEqual(await shared.resolve(), { values: { python: "shared" }, sources: { python: "shared:global" } });
  assert.throws(work.resolveSync, /未找到指定的 profile/);
  await work.init("user");
  assert.deepEqual(work.resolveSync(), { values: { python: "shared" }, sources: { python: "shared:global" } });
  assert.throws(() => createSharedSettings([declaration], { ...context, profile: "work" }), /profile/);
});

test("共用文件管理及 unset 保留无关原文，缺失不创建，含注释的删除安全拒绝", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const declaration = { id: "demo", fields: { python: { type: "string", shared: true } } };
  const shared = createSharedSettings([declaration], { cwd: path, home, env: {} });
  const missing = await shared.unset("directory", "python");
  assert.equal(missing.changed, false);
  await assert.rejects(readdir(join(path, ".jr-settings")), { code: "ENOENT" });
  const file = await put(".jr-settings/.shared.yaml", "# other plugin\nforeign:  'keep' # keep\npython: old\n");
  await shared.set("directory", "python", "new");
  assert.match(await readFile(file, "utf8"), /^# other plugin\nforeign:  'keep' # keep\n/);
  assert.deepEqual(shared.resolveSync(), { values: { python: "new" }, sources: { python: "shared:directory" } });
  await assert.rejects(shared.set("directory", "foreign", "changed"), /未知字段/);
  await assert.rejects(shared.unset("directory", "foreign"), /未知字段/);
  assert.deepEqual(await shared.unset("directory", "python"), { file, changed: true });
  assert.equal(await readFile(file, "utf8"), "# other plugin\nforeign:  'keep' # keep\n");
  assert.equal((await shared.unset("directory", "python")).changed, false);
  await writeFile(file, "foreign: 'keep'\npython: old # preserve\n");
  await assert.rejects(shared.unset("directory", "python"), /edit/);
  assert.equal(await readFile(file, "utf8"), "foreign: 'keep'\npython: old # preserve\n");
  await writeFile(file, "{foreign: 'keep', python: old}\n");
  await shared.unset("directory", "python");
  assert.equal(await readFile(file, "utf8"), "{foreign: 'keep'}\n");
  await writeFile(file, "\uFEFF---\r\npython: 'literal#value'\r\n...\r\n");
  await shared.unset("directory", "python");
  assert.equal(await readFile(file, "utf8"), "\uFEFF---\r\n{}\r\n...\r\n");
});

test("共用管理不能在目录层写入仅允许用户层的字段；单层检查指出手写越权", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const declaration = {
    id: "demo", fields: { restricted: { type: "string", shared: true }, python: { type: "string", shared: true } },
    sources: { restricted: ["user"] },
  };
  const shared = createSharedSettings([declaration], { cwd: path, home, env: {} });
  const original = "restricted: user-only\npython: allowed\nforeign: 'keep'\n";
  const file = await put(".jr-settings/.shared.yaml", original);
  assert.deepEqual(await shared.resolve(), { values: { python: "allowed" }, sources: { python: "shared:directory" } });
  assert(!Object.hasOwn(shared.schema("directory").properties, "restricted"));
  await assert.rejects(shared.check("directory"), /directory.*restricted.*不允许/);
  await assert.rejects(shared.set("directory", "restricted", "denied"), /restricted.*不允许/);
  await assert.rejects(shared.unset("directory", "restricted"), /不允许/);
  assert.equal(await readFile(file, "utf8"), original);
});

test("共用文件、Schema 和写入锁与同名旧插件的专属目录并存", async t => {
  const { path, home, put } = await projectWorkspace(t);
  const context = { cwd: path, home, env: {} };
  const ids = ["shared.yaml", "shared.schema.json", "shared.yaml.lock"];
  const declarations = ids.map(id => ({ id, fields: { python: { type: "string", shared: true } } }));
  const originals = await Promise.all(ids.map((id, i) => put(".jr-settings/" + id + "/settings.yaml", "python: legacy-" + i + "\n")));
  const shared = createSharedSettings(declarations, context);
  const { file, schemaFile } = await shared.init("directory");
  assert.equal(file, join(path, ".jr-settings", ".shared.yaml"));
  assert.equal(schemaFile, join(path, ".jr-settings", ".shared.schema.json"));
  assert.match(await readFile(file, "utf8"), /^# yaml-language-server: \$schema=\.\/\.shared\.schema\.json$/m);
  await shared.set("directory", "python", "common");
  assert.deepEqual(shared.resolveSync(), { values: { python: "common" }, sources: { python: "shared:directory" } });
  for (const [i, declaration] of declarations.entries()) {
    const dedicated = createSettings(declaration, context);
    assert.deepEqual(dedicated.resolveSync(), {
      values: { python: "legacy-" + i }, sources: { python: "directory" },
    });
    assert.equal(await readFile(originals[i], "utf8"), "python: legacy-" + i + "\n");
  }
  const former = createSettings(declarations[0], context);
  assert.deepEqual(await former.unset("directory", "python"), { file: originals[0], changed: true });
  assert.deepEqual(former.resolveSync(), { values: { python: "common" }, sources: { python: "shared:directory" } });
});
