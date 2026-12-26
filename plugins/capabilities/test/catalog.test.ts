import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { check } from "../src/audit.ts";
import { list, match } from "../src/discover.ts";

const example = join(import.meta.dirname, "../examples");
const stdin = { file: "-" };

function context(projectDir = example, input = "") {
  return {
    signal: new AbortController().signal,
    cli: { projectDir, cwd: projectDir, async *stdin() { yield input; } },
  };
}

async function fixture(dir: string, rules: unknown[], schema: unknown) {
  await writeFile(join(dir, "jr.yaml"), JSON.stringify({
    exports: { actions: { draw: { module: "./not-loaded.mjs", schema } } },
    capabilities: rules.map((match, i) => ({ name: "demo" + i, action: "$draw", match })),
  }));
}

test("只汇总直接挂载的清单；按当前别名输出动作，不加载模块或递归引入依赖", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  const app = join(lab.path, "app");
  await mkdir(app);
  const ctx = context(app, "tags: [多图]\nmatch: {images: 3}");
  await writeFile(join(lab.path, "image.yaml"), [
    "plugins: {inner: ./not-read.yaml}",
    "exports: {actions: {draw: {module: ./absent.mjs, schema: ./not-read.yaml}}}",
    "capabilities: [{name: 画室, action: $draw, tags: [多图], match: {images: {max: 3}}}]",
  ].join("\n"));
  for (const alias of ["studio", "other"]) {
    await writeFile(join(app, "jr.yaml"), "plugins: {" + alias + ": ../image.yaml}");
    const expected = { name: "画室", action: "$" + alias + ".draw" };
    assert.deepEqual((await match(stdin, ctx)).matches, [expected]);
    assert.deepEqual(await list({}, ctx), [{ ...expected, tags: ["多图"], match: { images: { max: 3 } } }]);
  }
  await writeFile(join(app, "jr.yaml"), "plugins: {}");
  assert.deepEqual(await list({}, ctx), []);
});

test("项目配置和插件声明共用公开动作；同名契约按各自的提供方定位", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  const ctx = context(lab.path);
  await writeFile(join(lab.path, "jr.yaml"), [
    "plugins: {a: ./a/jr.yaml, b: ./b/jr.yaml}",
    "capabilities: [{name: 自用, action: $a.draw, match: {images: 9}}]",
  ].join("\n"));
  for (const [alias, max] of [["a", 9], ["b", 6]] as const) {
    const dir = join(lab.path, alias);
    await mkdir(dir);
    await writeFile(join(dir, "jr.yaml"), [
      "exports: {actions: {draw: {module: ./draw.ts, schema: ./input.yaml}}}",
      "capabilities: [{name: " + alias + ", action: $draw, match: {images: 9}}]",
    ].join("\n"));
    await writeFile(join(dir, "input.yaml"), "properties: {images: {type: array, maxItems: " + max + "}}");
  }
  assert.deepEqual(await check({ name: "自用" }, ctx), { total: 1, unchecked: [] });
  await assert.rejects(check({}, ctx), /b\.draw.*images.*maxItems: 6/);
});

test("直接依赖中的私有动作不作为使用方能调用的入口", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  await writeFile(join(lab.path, "jr.yaml"), "plugins: {video: ./video.yaml}");
  await writeFile(join(lab.path, "video.yaml"), [
    "plugins: {internal: ./internal.mjs}",
    "exports: {actions: {render: ./render.mjs}}",
    "capabilities: [{name: 短镜, action: $internal}]",
  ].join("\n"));
  await assert.rejects(list({}, context(lab.path)), /video\.internal.*公开/);
});

test("依赖别名只代表公开的默认动作，检查沿用提供方的输入限制", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  const ctx = context(lab.path);
  await writeFile(join(lab.path, "jr.yaml"), [
    "plugins: {studio: ./studio.yaml}",
    "capabilities: [{name: 画室, action: $studio, match: {images: 7}}]",
  ].join("\n"));
  const file = join(lab.path, "studio.yaml");
  const actions = [
    "exports:",
    "  actions:",
    "    draw:",
    "      module: ./draw.ts",
    "      schema: {properties: {images: {type: array, maxItems: 6}}}",
  ].join("\n");
  await writeFile(file, actions);
  await assert.rejects(check({}, ctx), /\$studio.*未声明动作/);
  await writeFile(file, "defaultAction: draw\n" + actions);
  await assert.rejects(check({}, ctx), /\$studio.*images.*maxItems: 6/);
});

test("同一动作按名称和标签分列；12 图和 4k 不可跨组拼出命中", async () => {
  const ctx = context();
  assert.deepEqual((await list({ name: "a", tag: "多图" }, ctx)).map(e => e.name), ["画室 A"]);
  assert.deepEqual(await list({ name: "画室", tag: "多" }, ctx), []);
  assert.deepEqual(await list({ name: "修图" }, ctx), [{ name: "修图", action: "$edit", tags: ["生图"] }]);
  const result = await match({ file: "need.yaml", details: true }, ctx);
  assert.deepEqual(result.matches, [{ name: "画室 B", action: "$draw" }]);
  assert.deepEqual(result.unknown, [{ name: "修图", action: "$edit" }]);
  assert.deepEqual(result.excluded, [{ name: "画室 A", action: "$draw", conflicts: ["resolution", "images"] }]);
  const both = await match(stdin, context(example, "tags: [生图, 多图]\nmatch: {images: 6, resolution: 4k}"));
  assert.deepEqual(both.matches.map(row => row.name).sort(), ["画室 A", "画室 B"]);
  assert.deepEqual(both.unknown, []);
  assert.deepEqual((await check({}, ctx)).unchecked, []);
});

test("默认正整数、显式负数与小数、Unicode 长度和布尔值按实际类型比较", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  await fixture(lab.path, [{
    images: { max: 14 }, offset: { type: "integer", min: -2, max: 2 },
    weight: { type: "number", min: -0.5, max: 1 }, prompt: { type: "string", min: 1, max: 2 },
    audio: false, mode: ["a", "ab", "abc"],
  }], "./not-read.yaml");
  const query = (fields: string) => match(stdin, context(lab.path, "match: {" + fields + "}"));
  for (const fields of [
    "images: 1, offset: -2, weight: -0.5, prompt: 船🌊, audio: false, mode: abc",
    "images: 14, offset: 0, weight: 0.25, prompt: 船",
  ]) assert.equal((await query(fields)).matches.length, 1, fields);
  for (const fields of [
    "images: 0", "images: 1.5", "images: 15", "images: '1'", "offset: -3", "offset: 0.5",
    "weight: -0.51", "weight: 1.01", "prompt: ''", "prompt: 小船🌊", "prompt: 1", "audio: 'false'", "mode: bc",
  ]) assert.equal((await query(fields)).excludedCount, 1, fields);
  await assert.rejects(check({}, context(lab.path)), /not-read.yaml/);
});

test("组内冲突优先于缺项；任一组命中优先于未知，未知优先于全部排除", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  await fixture(lab.path, [
    [{ images: 6 }, { resolution: "4k", images: 6 }],
    [{ images: 6 }, { resolution: "2k" }],
    [{ images: 5 }, { resolution: "2k" }],
  ], false);
  const result = await match(stdin, context(lab.path, "match: {resolution: 4k, images: 6}"));
  assert.deepEqual(result.matches.map(e => e.name), ["demo0"]);
  assert.deepEqual(result.unknown.map(e => e.name), ["demo1"]);
  assert.equal(result.excludedCount, 1);
});

test("检查逐组对照外置契约，允许收窄；末项枚举、数量、类型和长度冲突一起报告", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  await writeFile(join(lab.path, "input.yaml"), JSON.stringify({
    type: "object", additionalProperties: false, properties: {
      images: { type: "array", maxItems: 9 }, mode: { enum: ["a", "b"] }, audio: { const: false },
      offset: { type: "integer", minimum: -2 }, prompt: { type: "string", maxLength: 80 },
    },
  }));
  await fixture(lab.path, [
    { images: { max: 6 }, mode: ["a", "b"], audio: false, offset: { type: "integer", min: -2 } },
    [{ images: 6 }, { images: { max: 14 }, mode: ["a", "b", "c", "d"], audio: true }],
    { prompt: { type: "string", max: 81 }, offset: { type: "number", min: -1 }, extra: true },
    { offset: { type: "integer", min: -3 } },
  ], "./input.yaml");
  const ctx = context(lab.path);
  assert.deepEqual(await check({ name: "demo0" }, ctx), { total: 1, unchecked: [] });
  await assert.rejects(check({}, ctx), (error: Error) => {
    for (const reason of [
      /demo1.*\[1\].images.*maxItems: 9/, /mode.*3.*enum/, /mode.*4.*enum/, /audio.*const/, /prompt.*maxLength: 80/,
      /offset.*integer/, /extra.*禁止/, /demo3.*minimum: -2/,
    ]) assert.match(error.message, reason);
    return true;
  });
});

test("无法判定的约束留给 JR；缺失动作和明确禁止的字段不能静默跳过", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  const ctx = context(lab.path);
  await fixture(lab.path, [{ prompt: "demo" }], { properties: { prompt: { type: "string", pattern: "^abc" } } });
  assert.match((await check({}, ctx)).unchecked.join(), /prompt/);
  await fixture(lab.path, [{ prompt: "demo" }], { properties: { prompt: false } });
  await assert.rejects(check({}, ctx), /prompt.*禁止/);
  await writeFile(join(lab.path, "jr.yaml"), "capabilities: [{name: demo, action: $absent}]");
  await assert.rejects(check({}, ctx), /absent.*未声明/);
});

test("声明和需求写错时指向出错字段，不降级为未命中", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-catalog-"));
  for (const bad of [
    [], ["a", null], { max: 0 }, { min: 0.1 }, { min: 3, max: 2 }, { pattern: "." }, { type: "string", max: -1 },
  ]) {
    await fixture(lab.path, [{ field: bad }], true);
    await assert.rejects(check({}, context(lab.path)), /demo0.*field/);
  }
  await assert.rejects(match(stdin, context(example, "match: {images: [a, b]}")), /需求.match.images/);
});

test("输入格式、文件读取、超长和取消分别报告，不把输入错误归为目标不符", async () => {
  for (const text of [
    "match: {images: 1, images: 2}", "match: &name {images: 1}", "match: {images: 1}\n---\n{}",
    "match: {images: .inf}", "[]",
  ]) {
    await assert.rejects(match(stdin, context(example, text)), /标准输入需求/);
  }
  await assert.rejects(match({ ...stdin, file: "absent.yaml" }, context()), /absent.yaml.*读取/);
  await assert.rejects(match(stdin, context(example, "x: " + "a".repeat(1024 * 1024))), /1 MiB/);
  const controller = new AbortController();
  const { cli } = context();
  async function* cancelled() {
    yield "prompt: x";
    controller.abort();
  }
  await assert.rejects(match(stdin, { cli: { ...cli, stdin: cancelled }, signal: controller.signal }), { name: "AbortError" });
});
