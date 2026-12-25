import assert from "node:assert/strict";
import { test } from "node:test";
import { validator } from "../../plugins/contracts/schema.ts";
import { compileSettings, sharedDeclaration } from "../../plugins/settings/contract.ts";

const id = "@fixture/image";
const quality = { type: "integer", default: 80, minimum: 1, maximum: 100, description: "有损质量" };
const marker = "PRIVATE_MARKER";

function rejectsSafely(run: () => unknown, reason: RegExp) {
  assert.throws(run, error => {
    assert(error instanceof Error);
    assert.match(error.message, reason);
    assert(!error.message.includes(marker));
    assert.equal(error.cause, undefined);
    return true;
  });
}

test("字段简写与完整声明共用提示、默认值和数值边界；编辑器副本不能改变运行契约", () => {
  const properties = {
    quality, format: { type: "string", default: "webp" }, rotate: { type: "boolean", default: true },
    scale: { type: "number", default: 1 },
  };
  const short = compileSettings({ id, fields: { quality: { ...quality }, format: "webp", rotate: true, scale: 1 } });
  const long = compileSettings({ id, schema: { type: "object", properties } });
  const file = { type: "object", additionalProperties: false, properties };
  const exported = short.fileSchema("user");
  assert.deepEqual(exported, file);
  assert.deepEqual(long.fileSchema("user"), file);
  const defaults = {
    values: { quality: 80, format: "webp", rotate: true, scale: 1 },
    sources: { quality: "default", format: "default", rotate: "default", scale: "default" },
  };
  assert.deepEqual(short.resolve({}), defaults);
  assert.deepEqual(long.resolve({}), defaults);
  assert.equal(short.parseValue("format", "false"), "false");
  assert.equal(short.parseValue("scale", "1.5"), 1.5);
  exported.properties.quality.maximum = 101;
  assert.deepEqual(short.fileSchema("user"), file);
  for (const text of ["1", "100"]) assert.equal(short.parseValue("quality", text), Number(text));
  for (const input of [0, 101, 1.5, "1", null]) {
    assert.throws(() => short.checkLayer("user", { quality: input }), /user.*quality/);
  }
  assert.throws(() => short.checkLayer("user", { quality: Infinity }), /user.*JSON/);
  assert.throws(() => short.parseValue("quality", "101"), /quality.*maximum/);
  rejectsSafely(() => short.checkLayer("directory", { quality: 90, [marker]: 1 }), /directory.*2.*未知/);
  assert.throws(() => compileSettings({ id, fields: { quality: { ...quality, default: 101 } } }), /default.*quality/);
});

test("每次按来源顺序重算，保留显式零、假和空值，环境只认传入的映射", () => {
  const c = compileSettings({
    id, fields: { quality, caption: { type: ["string", "null"] }, rotate: true, offset: 2 },
    env: { quality: "QUALITY", rotate: "ROTATE", caption: "CAPTION" },
  });
  const global = { quality: 85 }, user = { quality: 90 }, directory = { quality: 75 };
  for (const [layers, value, source] of [
    [{}, 80, "default"], [{ global }, 85, "global"], [{ user, global }, 90, "user"],
    [{ directory, user, global }, 75, "directory"],
  ] as const) {
    const result = c.resolve(layers);
    assert.equal(result.values.quality, value);
    assert.equal(result.sources.quality, source);
  }
  const env = { QUALITY: "81", ROTATE: "false", CAPTION: "null", offset: "12" };
  assert.deepEqual(c.resolve({ directory }, env), {
    values: { quality: 81, rotate: false, caption: null, offset: 2 },
    sources: { quality: "env", rotate: "env", caption: "env", offset: "default" },
  });
  assert.deepEqual(c.resolve({ user }, env, { quality: 80, offset: 0 }), {
    values: { quality: 80, rotate: false, caption: null, offset: 0 },
    sources: { quality: "explicit", rotate: "env", caption: "env", offset: "explicit" },
  });
  assert.throws(() => c.resolve({ global: { quality: 101 }, user }), /global.*quality/);
  assert.throws(() => c.resolve({}, { QUALITY: "101" }, user), /env.*quality/);
  assert.equal(c.parseValue("caption", "0"), "0");
});

test("单层可只填本地引用对象的一部分，条件、嵌套必填和根必填在合并后检查；数组不能跨层补项", () => {
  const c = compileSettings({ id, schema: {
    type: "object", required: ["format"],
    properties: {
      format: { enum: ["webp", "png"] },
      output: { $ref: "#/$defs/output" },
      variants: { type: "array", items: { $ref: "#/$defs/output" } },
    },
    $defs: { output: {
      type: "object", properties: { width: { type: "integer", minimum: 1 }, height: { type: "integer" } },
      required: ["width", "height"], additionalProperties: false,
    } },
    if: { properties: { format: { const: "webp" } }, required: ["format"] },
    then: { required: ["output"] },
  } });
  const file = validator(c.fileSchema("directory"), "file")!;
  const directory = { output: { width: 4 } };
  assert(file(directory));
  c.checkLayer("directory", directory);
  assert(!file({ output: { width: 0 } }));
  assert(file({ variants: [{ width: 4, height: 2 }] }));
  assert(!file({ variants: [{ width: 4 }] }));
  assert.throws(() => c.checkLayer("directory", { variants: [{ width: 4 }] }), /directory.*variants/);
  assert(!file({ format: "gif" }));
  assert.deepEqual(c.resolve({ user: { format: "png" } }).values, { format: "png" });
  assert.throws(() => c.resolve({ directory }), /format/);
  assert.throws(() => c.resolve({ user: { format: "webp" } }), /output/);
  assert.throws(() => c.resolve({ user: { format: "png" }, directory }), /directory\/output\/height/);
  const user = { format: "webp", output: { height: 2 } };
  assert.deepEqual(c.resolve({ user, directory }), {
    values: { format: "webp", output: { height: 2, width: 4 } },
    sources: { format: "user", output: "directory", "/output/height": "user", "/output/width": "directory" },
  });
});

test("组合字段保留可独立判断的范围，分支中的对象仍可跨层补齐", () => {
  const c = compileSettings({ id, schema: { properties: {
    quality: { anyOf: [quality, { const: "auto" }] },
    scale: { oneOf: [{ minimum: 1 }, { maximum: 100 }] },
    output: { allOf: [
      { type: "object", properties: { width: { type: "integer", minimum: 1 } }, required: ["width"] },
      { type: "object", properties: { height: { type: "integer" } }, required: ["height"] },
    ] },
  } } });
  const file = validator(c.fileSchema("directory"), "file", { warnings: false })!;
  // 即使没有 type，标量也不能把 oneOf 当成 anyOf：101 只匹配第一支，50 同时匹配两支。
  const directory = { quality: "auto", scale: 101, output: { width: 4 } };
  assert(file(directory));
  c.checkLayer("directory", directory);
  for (const [bad, reason] of [
    [{ quality: 101 }, /directory.*quality/],
    [{ scale: 50 }, /directory.*scale/],
    [{ output: { width: 0 } }, /directory.*output/],
  ] as const) {
    assert(!file(bad));
    assert.throws(() => c.checkLayer("directory", bad), reason);
  }
  assert.throws(() => c.resolve({ directory }), /directory\/output.*required/);
  assert.deepEqual(c.resolve({ directory, user: { output: { height: 2 } } }).values.output, { width: 4, height: 2 });
});

test("只合并数据，数组替换；对象被清空后不残留子来源或共享默认值", () => {
  const data = { $ref: "not-a-file", $merge: ["$run"], nested: { old: true } };
  const c = compileSettings({ id, fields: { data: { default: structuredClone(data) } } });
  const result = c.resolve({ user: { data: { $merge: [], nested: null } } });
  assert.deepEqual(result.values, { data: { $ref: "not-a-file", $merge: [], nested: null } });
  assert.deepEqual(result.sources, {
    data: "user", "/data/$ref": "default", "/data/$merge": "user", "/data/nested": "user",
  });
  assert.deepEqual(c.resolve({ user: { data: null }, directory: { data: { "a/b": 1 } } }), {
    values: { data: { "a/b": 1 } }, sources: { data: "directory", "/data/a~1b": "directory" },
  });
  assert.deepEqual(c.resolve({}).values, { data });
});

test("受保护字段和凭据引用在提示与单层检查时都限制来源，失败不带出数据", () => {
  const fields = { quality, target: "work", credentials: { secret: true } };
  const c = compileSettings({ id, fields, sources: { target: ["global"] } });
  const directory = c.fileSchema("directory");
  assert.deepEqual(directory.properties, { quality });
  assert.equal(c.resolve({ global: { target: "demo" } }).values.target, "demo");
  const ref = { from: "work-r2" };
  assert.deepEqual(c.resolve({ user: { credentials: ref } }).values.credentials, ref);
  const file = validator(c.fileSchema("user"), "file")!;
  assert(file({ credentials: ref }));
  for (const value of [marker, {}, { from: " " }, { from: "ok", [marker]: true }, { from: 1 }]) {
    assert(!file({ credentials: value }));
    rejectsSafely(() => c.checkLayer("user", { credentials: value }), /user.*credentials/);
  }
  rejectsSafely(() => c.checkLayer("user", { target: marker }), /user.*target/);
  assert.throws(() => c.resolve({ directory: { credentials: ref } }), /directory.*credentials/);
  assert.throws(() => c.resolve({}, {}, { credentials: ref }), /explicit.*credentials/);
  rejectsSafely(() => compileSettings({ id, fields, env: { credentials: "TOKEN" } }), /env/);
  rejectsSafely(() => compileSettings({ id, fields, sources: { credentials: ["directory"] } }), /sources/);
  rejectsSafely(() => compileSettings({ id, fields: { credentials: { secret: true, default: marker } } }), /凭据/);
  const schema = { properties: { credentials: { default: marker } } };
  rejectsSafely(() => compileSettings({ id, schema, secrets: ["credentials"] }), /凭据/);
});

test("无效声明不能降级为普通设置", () => {
  for (const [settings, reason] of [
    [{ id: "../other", fields: {} }, /settings\.id/],
    [{ id }, /fields.*schema/],
    [{ id, fields: {}, schema: {} }, /fields.*schema/],
    [{ id, schema: "./file.json" }, /schema/],
    [{ id, fields: {}, secrets: ["missing"] }, /secrets/],
    [{ id, fields: {}, sources: { unknown: ["global"] } }, /sources/],
    [{ id, fields: { quality }, sources: { quality: ["default"] } }, /sources/],
    [{ id, fields: { quality }, source: { quality: ["global"] } }, /未知/],
    [{ id, fields: { quality: { $ref: "https://invalid.example/schema" } } }, /\$ref/],
  ] as const) assert.throws(() => compileSettings(settings), reason);
});

test("完整声明同样限定凭据形状；动态键名、原始值和无效引用不进入诊断", () => {
  const c = compileSettings({
    id, secrets: ["credentials"],
    schema: { properties: {
      credentials: { type: "object", properties: { from: { enum: ["work"] } } },
      counters: { type: "object", additionalProperties: { type: "integer" } },
    } },
  });
  const ref = { from: "work" };
  assert.deepEqual(c.resolve({ global: { credentials: ref } }).values.credentials, ref);
  const other = { credentials: { from: "other" } };
  assert(!validator(c.fileSchema("user"), "file")!(other));
  assert.throws(() => c.checkLayer("user", other), /credentials/);
  rejectsSafely(() => c.resolve({ directory: { credentials: ref } }), /directory.*credentials/);
  rejectsSafely(() => c.resolve({ user: { credentials: { ...ref, token: marker } } }), /user.*credentials/);
  rejectsSafely(() => c.checkLayer("user", { counters: { [marker]: marker } }), /user.*counters/);
  rejectsSafely(() => c.parseValue("credentials", marker), /credentials/);
  const schema = { properties: { field: { $ref: "#/$defs/" + marker } } };
  rejectsSafely(() => compileSettings({ id, schema }), /\$ref/);
});

test("共用层按字段和来源过滤，先于全部专属层且保留嵌套来源", () => {
  const c = compileSettings({ id, fields: {
    data: { type: "object", shared: true, default: { a: 1 } },
    private: { type: "integer" }, limited: { type: "integer", shared: true },
  }, sources: { limited: ["user", "explicit"] }, env: { data: "DATA" } });
  const shared = { global: { data: { a: 2 }, limited: "ignored", private: "ignored", unknown: 4 },
    user: { data: { b: 3 }, limited: 9 }, directory: { data: { c: 4 } } };
  assert.deepEqual(c.resolve({ global: { data: { a: 5 }, private: 6 } }, {}, {}, shared), {
    values: { data: { a: 5, b: 3, c: 4 }, limited: 9, private: 6 },
    sources: { data: "global", "/data/a": "global", "/data/b": "shared:user", "/data/c": "shared:directory",
      limited: "shared:user", private: "global" },
  });
  assert.equal(c.resolve({}, { DATA: '{"env":true}' }, { data: { explicit: true } }, shared).sources.data, "explicit");
  assert.throws(() => c.resolve({}, {}, {}, { user: { limited: "bad" } }), /shared:user.*limited/);
  assert.throws(() => c.resolve({}, {}, {}, { invalid: {} } as never), /scope/);
});

test("共享声明只投影完整字段约束，拒绝不兼容权限和约束且不传播默认值", () => {
  const first = { id, schema: { properties: { path: { $ref: "#/$defs/path" }, private: { type: "string" } },
    required: ["private"], $defs: { path: { type: "object", properties: { default: { type: "integer", default: 4 } },
      required: ["default"], additionalProperties: false } } }, shared: ["path"], sources: { path: ["user", "explicit"] } };
  const second = { id: "other", fields: { path: { type: "object", properties: { default: { type: "integer", default: 7 } },
    required: ["default"], additionalProperties: false, shared: true, description: "other" } },
    sources: { path: ["explicit", "user"] } };
  const declaration = sharedDeclaration([first, second]);
  const c = compileSettings(declaration);
  assert.deepEqual(c.resolve({}).values, {});
  assert.deepEqual(c.resolve({ user: { path: { default: 8 } } }).values, { path: { default: 8 } });
  assert.throws(() => c.resolve({ user: { path: {} } }), /path.*required/);
  assert.throws(() => sharedDeclaration([first, { ...second, sources: { path: ["global"] } }]), /不兼容/);
  assert.throws(() => sharedDeclaration([first, { ...second, fields: { path: { shared: true, type: "string" } } }]), /不兼容/);
});

test("共用约束比较忽略必填顺序、枚举顺序和枚举对象的成员顺序", () => {
  const field = (required: string[], format: (number | { a: number; b: number })[]) => ({
    type: "object", shared: true, properties: { path: { type: "string" }, format: { enum: format } }, required,
  });
  const a = { id, fields: { output: field(["path", "format"], [1, { a: 2, b: 3 }]) } };
  const b = { id: "other", fields: { output: field(["format", "path"], [{ b: 3, a: 2 }, 1]) } };
  const c = compileSettings(sharedDeclaration([a, b]));
  const output = { path: "synthetic", format: { a: 2, b: 3 } };
  assert.deepEqual(c.resolve({ user: { output } }).values, { output });
  const conflict = { ...b, fields: { output: field(["format", "path"], [{ b: 3, a: 4 }, 1]) } };
  assert.throws(() => sharedDeclaration([a, conflict]), /不兼容/);
});

test("非法共享声明不降级，完整声明也只共享指定顶层字段", () => {
  for (const declaration of [
    { id, fields: { token: { secret: true, shared: true } } },
    { id, fields: { token: { secret: true } }, shared: ["token"] },
    { id, fields: { field: { shared: "yes", type: "string" } } },
    { id, fields: {}, shared: ["missing"] },
    { id, fields: {}, shared: "field" },
  ]) assert.throws(() => compileSettings(declaration), /shared|共用/);
  const c = compileSettings({ id, schema: { properties: { a: { type: "number" }, b: { type: "number" } } }, shared: ["a"] });
  assert.deepEqual(c.resolve({}, {}, {}, { user: { a: 1, b: 2 } }).values, { a: 1 });
});
