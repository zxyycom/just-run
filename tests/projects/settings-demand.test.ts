import assert from "node:assert/strict";
import { test } from "node:test";
import { createSettings } from "../../plugins/settings/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const declaration = { id: "image", fields: {
  quality: { type: "integer" }, format: { type: "string" },
  python: { type: "string" }, obj: { type: "object", properties: { a: { type: "integer" }, b: { type: "integer" } } },
  credentials: { secret: true },
} };

test("请求按字段、优先级与实例缓存求值，静态查看不执行", { timeout: 5_000 }, async t => {
  const lab = await projectWorkspace(t);
  const state = { calls: 0, slow: 0, started: Promise.withResolvers<void>(), release: Promise.withResolvers<void>() };
  (globalThis as typeof globalThis & { __demand: typeof state }).__demand = state;
  t.after(() => { delete (globalThis as { __demand?: unknown }).__demand; });
  await lab.put("jr.yaml", "plugins: {policy: ./wrong.yaml}\n");
  await lab.put("wrong.yaml", "exports: {actions: {image: ./missing.mjs}}\n");
  await lab.put(".jr-settings/image/settings.jr/ignored.yaml", "this is not a valid request: [\n");
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {image: ./actions.mjs#image, slow: ./actions.mjs#slow}}\n");
  await lab.put("global/actions.mjs", `export async function image() {
  const state = globalThis.__demand;
  if (++state.calls === 1) {
    state.started.resolve();
    await state.release.promise;
    return {quality: 80, format: "webp"};
  }
  return {quality: 85, format: "png"};
}
export function slow() { globalThis.__demand.slow++; return {python: "python"}; }`);
  await lab.put("home/.config/jr/settings/image/settings.jr/image.yaml", "provides: [quality, format]\nrun: {$policy.image: {}}\n");
  await lab.put("home/.config/jr/settings/image/settings.jr/python.yaml", "provides: [python]\nrun: {$policy.slow: {}}\n");
  const settings = createSettings(declaration, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  assert.equal(settings.inspect("quality").requests.length, 1);
  assert.equal(state.calls, 0);
  await settings.check();
  assert.equal(state.calls, 0);
  assert.throws(() => settings.resolveSync("quality"), /异步/);
  assert.deepEqual((await settings.resolve("quality", { quality: 75 })).values, { quality: 75 });
  assert.equal(state.calls, 0);
  const first = settings.resolve(["quality", "format"], { quality: 75 });
  await state.started.promise;
  assert.equal(state.calls, 1);
  assert.equal(state.slow, 0);
  // 先发起的读取仍在等待放行，第二次读取应能独立算出自己的值。
  try {
    assert.deepEqual((await settings.resolve("quality")).values, { quality: 85 });
    assert.equal(state.calls, 2);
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
  assert.deepEqual((await settings.resolve("obj")).values.obj, { a: 2, b: 4 });
  const both = await Promise.all([settings.resolve("obj"), settings.resolve("obj")]);
  assert.deepEqual(new Set(both.map(result => result.values.obj)), new Set([{ a: 3, b: 4 }, { a: 4, b: 4 }]));
  await lab.put(request, "provides: [credentials]\nrun: {$policy.image: {}}\n");
  assert.throws(() => settings.inspect(), /凭据/);
  await lab.put(request, "provides: [quality]\nrun: {$policy.image: {}}\n");
  await assert.rejects(settings.resolve("quality"), /provides/);
});

test("first 失败后重试，选定字段的绝对路径与结果声明均受约束", async t => {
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
  await assert.rejects(relative.resolve("quality"), /绝对/);
});

test("共用和专属来源保持静态优先级；跨字段条件按需保守加载", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {shared: ./shared.mjs, flag: ./flag.mjs}}\n");
  await lab.put("global/shared.mjs", "export default () => ({quality: 30});\n");
  await lab.put("global/flag.mjs", "export default () => ({enabled: true});\n");
  await lab.put("home/.config/jr/settings/.shared.jr/default.yaml", "provides: [quality]\nrun: {$policy.shared: {}}\n");
  await lab.put("global/settings/image/settings.yaml", "quality: 80\n");
  await lab.put("home/.config/jr/settings/image/settings.jr/flag.yaml", "provides: [enabled]\nrun: {$policy.flag: {}}\n");
  const settings = createSettings({ id: "image", shared: ["quality"], schema: {
    type: "object", properties: { quality: { type: "integer" }, enabled: { type: "boolean" } },
    if: { properties: { enabled: { const: true } }, required: ["enabled"] },
    then: { properties: { quality: { minimum: 50 } } },
  } }, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  const info = settings.inspect("quality");
  assert.equal(info.requests.length, 1);
  assert(info.requests[0].provides.includes("enabled"));
  assert.equal((await settings.resolve("quality")).values.quality, 80);
});

test("高层动态标量短路低层，缺键向下查找，部分对象继续合并", async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {value: ./value.mjs, fail: ./fail.mjs}}\n");
  await lab.put("global/value.mjs", "export default value => value;\n");
  await lab.put("global/fail.mjs", "export default () => { throw Error('covered request ran'); };\n");
  const global = "global/settings/image";
  const user = "home/.config/jr/settings";
  await lab.put(global + "/settings.jr/quality.yaml", "provides: [quality]\nrun: {$policy.fail: {}}\n");
  await lab.put(global + "/settings.jr/format.yaml", "provides: [format]\nrun: {$policy.value: {format: png}}\n");
  await lab.put(global + "/settings.jr/obj.yaml", "provides: [obj]\nrun: {$policy.value: {obj: {a: 2, b: 4}}}\n");
  const higher = await lab.put(user + "/image/settings.jr/result.yaml",
    "provides: [quality, format, obj]\nrun: {$policy.value: {quality: 85, obj: {a: 3}}}\n");
  await lab.put(user + "/.shared.jr/format.yaml", "provides: [format]\nrun: {$policy.fail: {}}\n");
  const settings = createSettings({ ...declaration, shared: ["format"] },
    { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  const { values, sources } = await settings.resolve(["quality", "format", "obj"]);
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

test("动作直接递归取自己的设置时报错", { timeout: 5_000 }, async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "plugins: {policy: ./policy.yaml}\n");
  await lab.put("global/policy.yaml", "exports: {actions: {value: ./value.mjs}}\n");
  await lab.put("global/value.mjs", "export default async () => (await globalThis.__readSettings()).values;\n");
  await lab.put("global/settings/image/settings.jr/quality.yaml", "provides: [quality]\nrun: {$policy.value: {}}\n");
  const settings = createSettings(declaration, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  const globals = globalThis as typeof globalThis & { __readSettings?: () => Promise<unknown> };
  globals.__readSettings = () => settings.resolve("quality");
  t.after(() => { delete globals.__readSettings; });
  await assert.rejects(settings.resolve("quality"), /quality\.yaml.*循环引用/);
});

test("两个来源互相依赖时分别报循环引用，修正后同一实例可重试", { timeout: 5_000 }, async t => {
  const lab = await projectWorkspace(t);
  await lab.put("global/jr.yaml", "exports: {actions: {value: ./value.mjs}}\n");
  await lab.put("global/value.mjs", "export default ({field}) => globalThis.__otherField(field);\n");
  for (const field of ["quality", "format"]) {
    await lab.put("global/settings/image/settings.jr/" + field + ".yaml",
      `provides: [${field}]\nrun: {$value: {field: ${field}}}\n`);
  }
  const settings = createSettings(declaration, { home: lab.home, jrHome: lab.file("global"), cwd: lab.path, env: {} });
  const globals = globalThis as typeof globalThis & { __otherField?: (field: string) => Promise<unknown> };
  globals.__otherField = field => settings.resolve(field === "format" ? "quality" : "format");
  t.after(() => { delete globals.__otherField; });
  await Promise.all(["quality", "format"].map(field => assert.rejects(settings.resolve(field), /循环引用/)));
  globals.__otherField = async field => field === "quality" ? { quality: 85 } : { format: "webp" };
  assert.deepEqual((await settings.resolve()).values, { quality: 85, format: "webp" });
});
