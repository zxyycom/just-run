import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { object, type Json } from "../../plugins/contracts/model.ts";
import { createSettings } from "../../plugins/settings/index.ts";
import { createSettings as createLayers } from "../../plugins/settings/layers.ts";
import { projectWorkspace } from "../support/workspace.ts";

const declaration = { id: "image", fields: {
  quality: { type: "integer" }, format: { type: "string" },
  python: { type: "string" }, obj: { type: "object", properties: { a: { type: "integer" }, b: { type: "integer" } } },
  credentials: { secret: true },
} };

test("内联动作按字段取值和复用；同层多字段请求仍可补齐其他字段", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const base = "home/.config/jr/settings/image/settings";
  const user = await put(base + ".yaml", "python: {$value: py}\nquality: {$value: 84}");
  const policy = await put(base + ".jr/policy.yaml",
    "provides: [quality, format]\nload: each\nrun: {$value: {quality: 55, format: webp}}");
  await put("global/settings/image/settings.yaml", "quality: {$value: 30}");
  const calls: Json[] = [];
  const settings = createSettings(declaration, { home, cwd: path, jrHome: file("global"), env: {} }, async ({ run }) => {
    assert(object(run));
    calls.push(run.$value);
    return run.$value;
  });
  assert.deepEqual(settings.inspect("quality").requests, [{ file: user, provides: ["quality"], load: "first" }]);
  assert.deepEqual((await settings.resolve("quality", { quality: 0 })).values, { quality: 0 });
  assert.deepEqual(calls, []);
  assert.deepEqual((await settings.resolve("python")).values, { python: "py" });
  assert.deepEqual(calls, ["py"]);
  assert.deepEqual((await settings.resolve("quality")).values, { quality: 84 });
  assert.deepEqual(calls, ["py", 84]);
  assert.deepEqual(await settings.resolve(["quality", "format"]), {
    values: { quality: 84, format: "webp" }, sources: { quality: user, format: policy },
  });
  await settings.set("user", "quality", '{"$value":80}');
  assert.deepEqual((await settings.resolve(["quality", "python"])).values, { quality: 80, python: "py" });
  assert.deepEqual(calls, ["py", 84, { quality: 55, format: "webp" }, 80]);
});

test("全局共用内联字段遵守来源、命名配置、结果校验和失败重试", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), profile: "work", env: {} };
  const shared = await put("global/settings/.shared.yaml", "quality: {$policy: {}}\npython: {$ignored: {}}");
  await put("home/.config/jr/settings/image/profiles/work.yaml", "{}");
  const calls: Json[] = [];
  const settings = createSettings({ id: "image", fields: {
    quality: { type: "integer", shared: true, default: 80 }, python: "py",
  } }, context, async ({ run }) => {
    calls.push(run);
    return calls.length === 1 ? { quality: 85 } : 88;
  });
  await assert.rejects(settings.resolve(), /quality.*type/);
  assert.deepEqual(await settings.resolve("quality"), { values: { quality: 88 }, sources: { quality: shared } });
  assert.deepEqual((await settings.resolve()).values, { quality: 88, python: "py" });
  assert.deepEqual(calls, [{ $policy: {} }, { $policy: {} }]);
});

test("按字段跳过无关请求；first 并发各自求值，后续复用首个成功值", { timeout: 5_000 }, async t => {
  const { home, path, put } = await projectWorkspace(t);
  await put(".jr-settings/image/settings.jr/ignored.yaml", "invalid: [");
  const dir = "home/.config/jr/settings/image/settings.jr/";
  await put(dir + "image.yaml", "provides: [quality, format]\nrun: {$image: {}}");
  await put(dir + "python.yaml", "provides: [python]\nrun: {$python: {}}");
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const calls: Json[] = [];
  const settings = createSettings(declaration, { home, cwd: path, env: {} }, async ({ run }): Promise<Json> => {
    calls.push(run);
    if (object(run) && "$python" in run) return { python: "py" };
    if (calls.length === 1) {
      started.resolve();
      await release.promise;
      return { quality: 80, format: "webp" };
    }
    return { quality: 85, format: "png" };
  });
  assert.throws(() => settings.resolveSync("quality"), /异步/);
  assert.deepEqual(settings.resolveSync("quality", { quality: 75 }).values, { quality: 75 });
  assert.deepEqual(calls, []);
  const first = settings.resolve(["quality", "format"], { quality: 75 });
  // 先发起的读取仍在等待放行，第二次读取应能独立算出自己的值。
  try {
    await Promise.race([started.promise, first.then(() => assert.fail("计算未启动，读取却已完成"))]);
    assert.deepEqual((await settings.resolve("quality")).values, { quality: 85 });
  } finally {
    release.resolve();
    assert.deepEqual((await first).values, { quality: 75, format: "webp" });
  }
  assert.deepEqual((await settings.resolve(["quality", "format"])).values, { quality: 85, format: "png" });
  assert.deepEqual(calls, [{ $image: {} }, { $image: {} }]);
  assert.equal((await settings.resolve("python")).values.python, "py");
});

test("请求每次读取、对象递归合并、输出与权限校验", async t => {
  const lab = await projectWorkspace(t);
  let calls = 0;
  const request = "home/.config/jr/settings/image/settings.jr/image.yaml";
  await lab.put(request, "provides: [obj]\nload: each\nrun: {$policy.image: {}}\n");
  await lab.put("home/.config/jr/settings/image/settings.yaml", "obj: {b: 4}\n");
  const settings = createSettings(declaration, { home: lab.home, cwd: lab.path, env: {} },
    async () => ({ obj: { a: ++calls } }));
  assert.deepEqual((await settings.resolve("obj")).values.obj, { a: 1, b: 4 });
  const both = await Promise.all([settings.resolve("obj"), settings.resolve("obj")]);
  assert.deepEqual(new Set(both.map(result => result.values.obj)), new Set([{ a: 2, b: 4 }, { a: 3, b: 4 }]));
  await lab.put(request, "provides: [credentials]\nrun: {$policy.image: {}}\n");
  assert.throws(() => settings.inspect(), /凭据/);
  await lab.put(request, "provides: [quality]\nrun: {$policy.image: {}}\n");
  await assert.rejects(settings.resolve("quality"), /provides/);
});

test("共用和专属来源保持静态优先级；跨字段条件按需保守加载", async t => {
  const lab = await projectWorkspace(t);
  const calls: Json[] = [];
  await lab.put("home/.config/jr/settings/.shared.jr/default.yaml", "provides: [quality]\nrun: {$policy.shared: {}}\n");
  await lab.put("global/settings/image/settings.yaml", "quality: 80\n");
  await lab.put("home/.config/jr/settings/image/settings.jr/flag.yaml", "provides: [enabled]\nrun: {$policy.flag: {}}\n");
  const settings = createSettings({ id: "image", shared: ["quality"], schema: {
    type: "object", properties: { quality: { type: "integer" }, enabled: { type: "boolean" } },
    if: { properties: { enabled: { const: true } }, required: ["enabled"] },
    then: { properties: { quality: { minimum: 50 } } },
  } }, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} }, async ({ run }) => {
    calls.push(run);
    return { enabled: true };
  });
  assert.deepEqual((await settings.resolve("quality")).values, { quality: 80 });
  await assert.rejects(settings.resolve("quality", { quality: 40 }), /quality.*minimum/);
  assert.deepEqual(calls, [{ "$policy.flag": {} }]);
});

test("高层动态标量短路低层，缺键向下查找，部分对象继续合并", async t => {
  const lab = await projectWorkspace(t);
  const global = "global/settings/image";
  const user = "home/.config/jr/settings";
  await lab.put(global + "/settings.jr/quality.yaml", "provides: [quality]\nrun: {$policy.fail: {}}\n");
  await lab.put(global + "/settings.jr/format.yaml", "provides: [format]\nrun: {$policy.value: {format: png}}\n");
  await lab.put(global + "/settings.jr/obj.yaml", "provides: [obj]\nrun: {$policy.value: {obj: {a: 2, b: 4}}}\n");
  const higher = await lab.put(user + "/image/settings.jr/result.yaml",
    "provides: [quality, format, obj]\nrun: {$policy.value: {quality: 85, obj: {a: 3}}}\n");
  await lab.put(user + "/.shared.jr/format.yaml", "provides: [format]\nrun: {$policy.fail: {}}\n");
  const calls: string[] = [];
  const settings = createSettings({ ...declaration, shared: ["format"] },
    { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} }, async ({ run }) => {
      assert(object(run));
      const [action] = Object.keys(run);
      calls.push(action);
      return run[action];
    });
  const { values, sources } = await settings.resolve(["quality", "format", "obj"]);
  assert.deepEqual(calls, ["$policy.value", "$policy.value", "$policy.value"]);
  assert.deepEqual(values, { quality: 85, format: "png", obj: { a: 3, b: 4 } });
  assert.equal(sources.quality, higher);
  assert.equal(sources["/obj/a"], higher);
  assert.equal(sources["/obj/b"], lab.file(global + "/settings.jr/obj.yaml"));
});

test("纯请求 profile 独立于普通文件，改 provides 后不能复用旧值，共用请求不接管私有字段", async t => {
  const { home, path, put } = await projectWorkspace(t);
  const user = "home/.config/jr/settings";
  const file = user + "/image/profiles/work.jr/input.yaml";
  await put(file, "provides: [quality]\nrun: {$profile: {}}");
  await put(user + "/image/settings.yaml", "format: ignored");
  await put(user + "/.shared.jr/default.yaml", "provides: [quality, format]\nrun: {$shared: {}}");
  let reads = 0;
  const settings = createSettings({ ...declaration, shared: ["format"] },
    { profile: "work", home, cwd: path, env: {} }, async ({ run }): Promise<Json> => {
      assert(object(run));
      if ("$shared" in run) return { quality: "other plugin", format: "webp" };
      return ++reads === 1 ? { quality: 80 } : { obj: { a: 6 } };
    });
  assert.equal((await settings.check("user")).ok, false);
  assert.deepEqual((await settings.resolve()).values, { quality: 80, format: "webp" });
  await put(file, "provides: [obj]\nrun: {$profile: {}}");
  assert.deepEqual((await settings.resolve()).values, { obj: { a: 6 }, format: "webp" });
});

test("无来源的必填项在加载动作前报错；独立选择和能补齐的请求不受影响", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), env: {} };
  const settings = createSettings({ id: "image", secrets: ["credentials"], shared: ["format"], schema: {
    properties: { quality: { type: "integer" }, format: { type: "string" }, credentials: { type: "object" } },
    required: ["quality", "format", "credentials"],
  } }, context);
  const loaded = file("loaded");
  await put("global/jr.yaml", "exports: {actions: {pick: ./pick.mjs, policy: ./pick.mjs#policy}}");
  await put("global/pick.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(${JSON.stringify(loaded)}, "");
    export default () => 85;
    export const policy = value => value;`);
  const base = "home/.config/jr/settings/image/settings";
  await put(base + ".yaml", "quality: {$pick: {}}");
  // 共用请求给别的插件提供的同名字段，不是本插件的凭据来源。
  const policy = "home/.config/jr/settings/.shared.jr/policy.yaml";
  await put(policy, "provides: [format, credentials]\nrun: {$policy: {format: webp}}");
  await assert.rejects(settings.resolve(), /credentials.*required/);
  assert.throws(() => settings.inspect(), /credentials.*required/);
  await assert.rejects(settings.check(), /credentials.*required/);
  assert.equal((await settings.check("user")).ok, false);
  assert(!existsSync(loaded));
  assert.deepEqual((await settings.resolve("quality")).values, { quality: 85 });
  assert(existsSync(loaded));
  await settings.set("user", "credentials", '{"from":"fixture"}');
  assert.deepEqual((await settings.resolve()).values, { quality: 85, format: "webp", credentials: { from: "fixture" } });
  await put(policy, "provides: [format]\nrun: {$policy: {}}");
  await assert.rejects(settings.resolve(), /format.*required/);
});

test("普通函数可补必填值；缺少其他必填项时不调用，跨字段约束仍检查整份设置", async t => {
  const { home, path } = await projectWorkspace(t);
  const context = { home, cwd: path, env: {} };
  const schema = { properties: { quality: { type: "integer" }, format: { type: "string" } }, required: ["quality", "format"] };
  let calls = 0;
  const defaults = { quality: () => ++calls };
  const settings = createLayers({ id: "image", schema }, context, defaults);
  const coupled = createLayers({ id: "image", schema: {
    properties: schema.properties, allOf: [{ $ref: "#/$defs/selection" }],
    $defs: { selection: { allOf: [{ required: ["format"] }] } },
  } }, context, defaults);
  await assert.rejects(settings.resolve(), /format.*required/);
  await assert.rejects(coupled.resolve("quality"), /format.*required/);
  assert.equal(calls, 0);
  assert.deepEqual((await settings.resolve("quality")).values, { quality: 1 });
  assert.deepEqual((await coupled.resolve("quality", { format: "png" })).values, { quality: 2 });
});

test("inspect 只要求所选独立字段，根约束仍须校验未选字段", async t => {
  const { home, path } = await projectWorkspace(t);
  const context = { home, cwd: path, env: {} };
  const properties = { quality: { type: "integer" }, format: { type: "string" } };
  const settings = createSettings({ id: "image", schema: { properties, required: ["quality", "format"] } }, context);
  assert.throws(() => settings.inspect("format"), /format.*required/);
  assert.deepEqual(settings.inspect("quality", { quality: 80 }),
    { values: { quality: 80 }, sources: { quality: "explicit" }, requests: [] });
  const coupled = createSettings({ id: "image", schema: { properties, const: { quality: 80, format: "webp" } } }, context);
  assert.deepEqual(coupled.resolveSync("quality", { quality: 80, format: "webp" }).values, { quality: 80 });
  assert.throws(() => coupled.resolveSync("quality", { quality: 80, format: "png" }), /const/);
});

test("同一来源允许有终止条件的再次进入", { timeout: 5_000 }, async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "exports: {actions: {value: ./value.mjs}}\n");
  const action = await lab.put("global/value.mjs", "export const source = {}; export default () => source.read();\n");
  await lab.put("global/settings/image/settings.jr/quality.yaml", "provides: [quality]\nrun: {$value: {}}\n");
  const settings = createSettings(declaration, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  const { source } = await import(pathToFileURL(action).href);
  let calls = 0;
  source.read = async () => ++calls === 3 ? { quality: 85 } : (await settings.resolve("quality")).values;
  assert.equal((await settings.resolve("quality")).values.quality, 85);
  assert.equal(calls, 3);
  assert.equal((await settings.resolve("quality")).values.quality, 85);
  assert.equal(calls, 3);
});
