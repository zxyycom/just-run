import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { object } from "../../plugins/contracts/model.ts";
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
  await put("jr.yaml", "exports: {actions: {findPython: ./wrong.mjs}}");
  await put("global/jr.yaml", { exports: { actions: {
    double: "./actions.mjs#double", findPython: "./actions.mjs#findPython", legacy: "./actions.mjs#legacy",
  } } });
  const actions = await put("global/actions.mjs", `
    export const calls = [];
    export const double = n => { calls.push(n); return n * 2; };
    export const findPython = () => { calls.push("python"); return "/bin/python"; };
    export const legacy = () => { calls.push("legacy"); return { quality: 55, format: "webp" }; };
  `);
  const { calls } = await import(pathToFileURL(actions).href);
  const base = "home/.config/jr/settings/image/settings";
  const user = await put(base + ".yaml", "python: {$findPython: {}}\nquality: {$double: 42}\n");
  const old = await put(base + ".jr/policy.yaml", "provides: [quality, format]\nload: each\nrun: {$legacy: {}}");
  await put("global/settings/image/settings.yaml", "quality: {$missing: {}}");
  const settings = createSettings(declaration, { home, cwd: path, jrHome: file("global"), env: {} });
  assert.deepEqual(settings.inspect("quality").requests, [{ file: user, provides: ["quality"], load: "first" }]);
  assert.equal((await settings.check("user")).ok, false);
  assert.deepEqual((await settings.resolve("quality", { quality: 0 })).values, { quality: 0 });
  assert.equal((await settings.resolve(undefined, { quality: 0, python: "py", format: "png" })).values.python, "py");
  assert.deepEqual(calls, []);
  assert.deepEqual(await settings.resolve("python"), { values: { python: "/bin/python" }, sources: { python: user } });
  assert.deepEqual(calls, ["python"]);
  assert.deepEqual((await settings.resolve("quality")).values, { quality: 84 });
  assert.deepEqual(calls, ["python", 42]);
  assert.deepEqual(await settings.resolve(["quality", "format"]), {
    values: { quality: 84, format: "webp" }, sources: { quality: user, format: old },
  });
  await settings.set("user", "quality", '{"$double":40}');
  assert.deepEqual((await settings.resolve(["quality", "python"])).values, { quality: 80, python: "/bin/python" });
  assert.deepEqual(calls, ["python", 42, "legacy", 40]);
});

test("全局共用内联字段遵守来源、命名配置、结果校验和失败重试", async t => {
  const { file, home, path, put } = await projectWorkspace(t);
  const context = { home, cwd: path, jrHome: file("global"), profile: "work", env: {} };
  const shared = await put("global/settings/.shared.yaml", "quality: {$policy: {}}\npython: {$ignored: {}}");
  await put("home/.config/jr/settings/image/profiles/work.yaml", "{}");
  await put("global/jr.yaml", "exports: {actions: {policy: ./policy.mjs}}");
  await put("global/policy.mjs", "let n = 0; export default () => [{quality: 85}, 101, 88][n++];");
  const settings = createSettings({ id: "image", fields: {
    quality: { type: "integer", maximum: 100, shared: true, default: 80 }, python: "py",
  } }, context);
  assert.deepEqual(settings.inspect("quality").requests, [{ file: shared, provides: ["quality"], load: "first" }]);
  await assert.rejects(settings.resolve(), /quality.*type/);
  await assert.rejects(settings.resolve(), /quality.*maximum/);
  assert.deepEqual(await settings.resolve("quality"), { values: { quality: 88 }, sources: { quality: shared } });
  assert.deepEqual((await settings.resolve()).values, { quality: 88, python: "py" });
});

test("按字段跳过无关请求；first 并发各自求值，后续复用首个成功值", { timeout: 5_000 }, async t => {
  const lab = await projectWorkspace(t);
  const state = { calls: 0, slow: 0, started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  await lab.put("jr.yaml", "plugins: {policy: ./wrong.yaml}\n");
  await lab.put("wrong.yaml", "exports: {actions: {image: ./missing.mjs}}\n");
  await lab.put(".jr-settings/image/settings.jr/ignored.yaml", "this is not a valid request: [\n");
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {image: ./actions.mjs#image, slow: ./actions.mjs#slow}}\n");
  const actions = await lab.put("global/actions.mjs", `export const policy = {};
export const image = () => policy.image();
export const slow = () => policy.slow();`);
  const { policy } = await import(pathToFileURL(actions).href);
  policy.image = async () => {
    if (++state.calls === 1) {
      state.started.resolve();
      await state.release.promise;
      return { quality: 80, format: "webp" };
    }
    return { quality: 85, format: "png" };
  };
  policy.slow = () => {
    state.slow++;
    return { python: "python" };
  };
  await lab.put("home/.config/jr/settings/image/settings.jr/image.yaml", "provides: [quality, format]\nrun: {$policy.image: {}}\n");
  await lab.put("home/.config/jr/settings/image/settings.jr/python.yaml", "provides: [python]\nrun: {$policy.slow: {}}\n");
  const settings = createSettings(declaration, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  assert.throws(() => settings.resolveSync("quality"), /异步/);
  assert.deepEqual((await settings.resolve("quality", { quality: 75 })).values, { quality: 75 });
  assert.equal(state.calls, 0);
  const first = settings.resolve(["quality", "format"], { quality: 75 });
  // 先发起的读取仍在等待放行，第二次读取应能独立算出自己的值。
  try {
    await Promise.race([state.started.promise, first.then(() => assert.fail("计算未启动，读取却已完成"))]);
    assert.deepEqual((await settings.resolve("quality")).values, { quality: 85 });
  } finally {
    state.release.resolve();
  }
  assert.deepEqual((await first).values, { quality: 75, format: "webp" });
  assert.deepEqual((await settings.resolve(["quality", "format"])).values, { quality: 85, format: "png" });
  assert.equal(state.calls, 2);
  assert.equal(state.slow, 0);
  assert.equal((await settings.resolve("python")).values.python, "python");
  assert.equal(state.slow, 1);
});

test("请求每次读取、对象递归合并、输出与权限校验", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {image: ./actions.mjs}}\n");
  await lab.put("global/actions.mjs", "let n = 0; export default () => ({obj: {a: ++n}});\n");
  const request = "home/.config/jr/settings/image/settings.jr/image.yaml";
  await lab.put(request, "provides: [obj]\nload: each\nrun: {$policy.image: {}}\n");
  await lab.put("home/.config/jr/settings/image/settings.yaml", "obj: {b: 4}\n");
  const context = { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} };
  const settings = createSettings(declaration, context);
  assert.deepEqual((await settings.resolve("obj")).values.obj, { a: 1, b: 4 });
  const both = await Promise.all([settings.resolve("obj"), settings.resolve("obj")]);
  assert.deepEqual(new Set(both.map(result => result.values.obj)), new Set([{ a: 2, b: 4 }, { a: 3, b: 4 }]));
  await lab.put(request, "provides: [credentials]\nrun: {$policy.image: {}}\n");
  assert.throws(() => settings.inspect(), /凭据/);
  await lab.put(request, "provides: [quality]\nrun: {$policy.image: {}}\n");
  await assert.rejects(settings.resolve("quality"), /provides/);
});

test("first 无效结果可重试；动态来源和执行项目需要绝对根", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {image: ./retry.mjs}}\n");
  await lab.put("global/retry.mjs", "let n = 0; export default () => ++n === 1 ? {quality: 'bad'} : {quality: 85};\n");
  await lab.put("home/.config/jr/settings/image/settings.jr/image.yaml", "provides: [quality]\nrun: {$policy.image: {}}\n");
  const context = { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} };
  const settings = createSettings(declaration, context);
  await assert.rejects(settings.resolve("quality"), /校验失败/);
  assert.equal((await settings.resolve("quality")).values.quality, 85);
  const relative = createSettings(declaration, { ...context, jrHome: "global" });
  await assert.rejects(relative.resolve("quality"), /JR_HOME.*绝对/);
  const relativeHome = createSettings(declaration, { ...context, home: "home" });
  assert.throws(() => relativeHome.inspect("quality"), /user.*绝对/);
});

test("空 JR_HOME 环境变量沿用用户主目录，不从调用目录读取全局设置", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("home/.jr/settings/image/settings.yaml", "quality: 80\n");
  await lab.put("settings/image/settings.yaml", "quality: 30\n");
  const settings = createSettings(declaration, { home: lab.home, cwd: lab.path, env: { JR_HOME: "" } });
  assert.deepEqual(settings.resolveSync("quality"), { values: { quality: 80 }, sources: { quality: "global" } });
});

test("共用和专属来源保持静态优先级；跨字段条件按需保守加载", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {shared: ./shared.mjs, flag: ./flag.mjs}}\n");
  await lab.put("global/shared.mjs", "export default () => { throw Error('covered shared request ran'); };\n");
  await lab.put("global/flag.mjs", "export default () => ({enabled: true});\n");
  await lab.put("home/.config/jr/settings/.shared.jr/default.yaml", "provides: [quality]\nrun: {$policy.shared: {}}\n");
  await lab.put("global/settings/image/settings.yaml", "quality: 80\n");
  await lab.put("home/.config/jr/settings/image/settings.jr/flag.yaml", "provides: [enabled]\nrun: {$policy.flag: {}}\n");
  const settings = createSettings({ id: "image", shared: ["quality"], schema: {
    type: "object", properties: { quality: { type: "integer" }, enabled: { type: "boolean" } },
    if: { properties: { enabled: { const: true } }, required: ["enabled"] },
    then: { properties: { quality: { minimum: 50 } } },
  } }, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  assert.deepEqual((await settings.resolve("quality")).values, { quality: 80 });
  await assert.rejects(settings.resolve("quality", { quality: 40 }), /quality.*minimum/);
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

test("纯请求 profile 可读取，共用请求隔离同名私有字段，缓存不复用已改写的来源", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {value: ./value.mjs}}\n");
  await lab.put("global/value.mjs", "export default value => value;\n");
  const user = "home/.config/jr/settings";
  const file = user + "/image/profiles/work.jr/input.yaml";
  await lab.put(file, "provides: [quality]\nrun: {$policy.value: {quality: 80}}\n");
  await lab.put(user + "/image/settings.yaml", "format: ignored\n");
  await lab.put(user + "/.shared.jr/default.yaml",
    "provides: [quality, format]\nrun: {$policy.value: {quality: 'other plugin', format: webp}}\n");
  const env = { JR_HOME: lab.file("global") };
  const settings = createSettings({ ...declaration, shared: ["format"] },
    { profile: "work", home: lab.home, cwd: lab.path, env });
  assert.equal((await settings.check("user")).ok, false);
  assert.deepEqual((await settings.resolve()).values, { quality: 80, format: "webp" });
  await lab.put(file, "provides: [obj]\nrun: {$policy.value: {obj: {a: 6}}}\n");
  env.JR_HOME = lab.file("other");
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
  assert(!existsSync(loaded));
  assert.throws(() => settings.inspect(), /credentials.*required/);
  await assert.rejects(settings.check(), /credentials.*required/);
  assert.equal((await settings.check("user")).ok, false);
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

test("无待取请求时 inspect 校验完整结果，字段选择仅要求选定的独立字段", async t => {
  const lab = await projectWorkspace(t);
  const settings = createSettings({ id: "image", schema: {
    properties: { quality: { type: "integer" }, format: { type: "string" } },
    required: ["quality", "format"],
  } }, { home: lab.home, cwd: lab.path, env: {} });
  assert.throws(() => settings.inspect(), /quality.*required/);
  assert.throws(() => settings.inspect("format"), /format.*required/);
  assert.deepEqual(settings.inspect("quality", { quality: 80 }),
    { values: { quality: 80 }, sources: { quality: "explicit" }, requests: [] });
  const coupled = createSettings({ id: "image", schema: {
    properties: { quality: { type: "integer" }, format: { type: "string" } },
    const: { quality: 80, format: "webp" },
  } }, { home: lab.home, cwd: lab.path, env: {} });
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
