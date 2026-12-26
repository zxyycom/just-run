import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Ajv } from "ajv";
import schema from "../resources/schemas/models.schema.json" with { type: "json" };
import sample from "../examples/benchmark.json" with { type: "json" };
import { benchmarks } from "../src/benchmarks.ts";
import { match } from "../src/match.ts";
import { models } from "../src/models.ts";
import { offline } from "./offline.ts";

const jev = "typesafe/jev-1.16";
const gemini = "google/gemini-decision-2";
const dual = "baseten/bison-1";

// 数值仅用于区分边界、网关和缺值，不代表任何供应商的参数。
async function parameters(t: TestContext) {
  const { dir } = await offline(t);
  const file = join(dir, "models.json");
  await writeFile(file, JSON.stringify({ models: {
    [dual]: { gateways: {
      vercel: { contextTokens: 37, inputUsdPerMillionTokens: 0 },
      openrouter: { contextTokens: 73, inputUsdPerMillionTokens: 7.25 },
    } },
    [gemini]: { gateways: { vercel: { contextTokens: 53 }, openrouter: { contextTokens: 99 } } },
    [jev]: { gateways: { openrouter: { contextTokens: null, inputUsdPerMillionTokens: 2 } } },
    "example/unlisted": { gateways: { vercel: { contextTokens: 99 } } },
  } }));
  process.env.SYSTEM_ONE_MODELS_SNAPSHOT = file;
}

async function list(query: Omit<Parameters<typeof models>[0], "model">) {
  const result = await models(query);
  assert.ok("models" in result);
  return new Map(result.models.map(item => [item.model, item.formats]));
}

test("目录契约区分非法筛选值与有效的无匹配组合", async () => {
  const validate = new Ajv({ strict: true }).compile(schema);
  assert.ok(validate({ format: "openrouter", input: "audio", question: "multiChoice", context: 1, native: false }));
  for (const bad of [{ format: "magpie" }, { input: "sound" }, { question: "mutliChoice" }]) {
    assert.ok(!validate(bad));
  }
  for (const context of [0, 1.5]) assert.ok(!validate({ context }));
  assert.ok(!validate({ native: "false" }));
  await assert.rejects(models({ model: "test/unknown" }), /未收录/);
});

test("不提供模型参数仍可离线选路，未知窗口和价格不冒充零值", async t => {
  await offline(t);
  assert.partialDeepStrictEqual(await models({ model: dual }), { gateways: { vercel: null, openrouter: null } });
  assert.equal((await list({ context: 1 })).size, 0);
  const { matches } = await match({ input: "已送达", questions: { done: { boolean: "已送达吗？" } } });
  assert.ok(matches.some(row => row.model === dual));
  assert.ok(matches.every(row => row.contextTokens === null));
});

test("格式和窗口在同一网关上匹配，包含下限且排除未知和未登记路线", async t => {
  await parameters(t);
  assert.deepEqual((await list({ context: 38 })).get(dual), ["openrouter"]);
  const detail = await models({ model: dual, context: 73 });
  assert.ok("gateways" in detail);
  assert.deepEqual(detail.formats, ["openrouter"]);
  assert.deepEqual(Object.keys(detail.gateways), ["openrouter"]);
  assert.deepEqual((await list({ context: 37, format: "vercel" })).get(dual), ["vercel"]);
  await assert.rejects(models({ model: dual, context: 38, format: "vercel" }), /筛选/);
  assert.equal((await list({ context: 74 })).size, 0);
  assert.ok(!(await list({ context: 1 })).has(jev));
});

test("参数快照须用绝对路径，读取和数值错误不能静默当作缺值", async t => {
  const { dir } = await offline(t);
  const detail = () => models({ model: dual });
  process.env.SYSTEM_ONE_MODELS_SNAPSHOT = "models.json";
  await assert.rejects(detail, /SYSTEM_ONE_MODELS_SNAPSHOT.*绝对路径/);
  const file = join(dir, "missing.json");
  process.env.SYSTEM_ONE_MODELS_SNAPSHOT = file;
  await assert.rejects(detail, /无法读取.*SYSTEM_ONE_MODELS_SNAPSHOT/);
  for (const vercel of [{ contextTokens: 0 }, { contextTokens: 1.5 }, { inputUsdPerMillionTokens: -1 }]) {
    await writeFile(file, JSON.stringify({ models: { [dual]: { gateways: { vercel } } } }));
    await assert.rejects(detail, /模型参数快照字段无效.*vercel/);
  }
  for (const [data, field] of [
    [{ models: [] }, /models/],
    [{ models: { [dual]: { gateways: [] } } }, /gateways/],
    [{ models: { [dual]: { gateways: { vercel: [] } } } }, /vercel/],
  ] as const) {
    await writeFile(file, JSON.stringify(data));
    await assert.rejects(detail, field);
  }
  assert.ok((await list({})).has(dual));
});

test("未配置评测不冒充分数；只对登记型号关联外部快照，不影响路由", async t => {
  const { dir } = await offline(t);
  assert.deepEqual(await benchmarks(), { benchmarks: [] });
  await assert.rejects(benchmarks({ benchmark: "aa" }), /SYSTEM_ONE_AA_SNAPSHOT/);
  assert.partialDeepStrictEqual(await models({ model: gemini }), { aaDecisionIndex: null });
  const file = join(dir, "aa.json");
  const data = structuredClone(sample);
  const rows = data.snapshots[0].models;
  rows.push({ ...rows[0], model: gemini, score: 12.3456 });
  await writeFile(file, JSON.stringify(data));
  process.env.SYSTEM_ONE_AA_SNAPSHOT = file;
  assert.partialDeepStrictEqual(await models({ model: gemini }), { aaDecisionIndex: { score: 12.35, version: "example" } });
  assert.partialDeepStrictEqual(await benchmarks({ benchmark: "aa", model: gemini }), { score: 12.3456 });
  assert.partialDeepStrictEqual(await benchmarks({ benchmark: "aa", model: "example/unlisted" }), {
    adapted: false, accuracyIndex: null, tasks: { demo: { actualPercent: 0, scoreWeightPercent: 100 } },
  });
  assert.equal((await list({})).has("example/unlisted"), false);
  const invalid = [
    { ...data, metrics: [] },
    { ...data, tasks: [] },
    { ...data, snapshots: [{ ...data.snapshots[0], models: [{ ...rows[0], tasks: [] }] }] },
  ];
  for (const snapshot of invalid) {
    await writeFile(file, JSON.stringify(snapshot));
    await assert.rejects(benchmarks({ benchmark: "aa", model: "example/unlisted" }), /快照字段无效/);
  }
  await writeFile(file, "{}");
  await assert.rejects(benchmarks(), /快照字段/);
  assert.ok((await list({})).has(gemini));
});

test("不同网关的输入价格分别展示，区分零价、缺字段和缺整条记录", async t => {
  await parameters(t);
  assert.partialDeepStrictEqual(await models({ model: dual }), {
    gateways: { vercel: { inputUsdPerMillionTokens: 0 }, openrouter: { inputUsdPerMillionTokens: 7.25 } },
  });
  assert.partialDeepStrictEqual(await models({ model: gemini }), {
    gateways: { vercel: { contextTokens: 53, inputUsdPerMillionTokens: null } },
  });
  assert.partialDeepStrictEqual(await models({ model: jev }), {
    gateways: { openrouter: { contextTokens: null, inputUsdPerMillionTokens: 2 } },
  });
  assert.partialDeepStrictEqual(await models({ model: "perplexity/pplx-decider-v1.3" }), { gateways: { openrouter: null } });
});

test("定位按目标区分原生框选、原文区间与候选选择；不支持不等于非原生", async () => {
  const locate = (input: string, native: boolean) => list({ question: "locate", input, native });
  assert.ok((await locate("image", true)).has(jev));
  assert.ok(!(await list({ input: "image", question: "locate", format: "openrouter" })).has("nace-ai/drex-max-v2"));
  assert.ok(!(await locate("image", false)).has(gemini));
  const text = await locate("text", true);
  assert.ok(text.has("cloudflare/clairic") && !text.has(jev));
  assert.ok((await locate("text", false)).has(jev));
  assert.ok((await locate("video", false)).has(gemini) && !(await locate("video", true)).has(gemini));
});

test("原生单选和显式逐项判断分别筛选", async t => {
  await offline(t);
  assert.ok((await list({ question: "choice", native: true })).has(gemini));
  assert.ok(!(await list({ question: "multiChoice", native: true })).has(gemini));
  assert.ok((await list({ question: "multiChoice", native: false })).has(gemini));
  assert.partialDeepStrictEqual(await models({ model: jev }), {
    native: { choice: true, multiChoice: false, locate: { text: false, image: true } },
  });
});

test("整份图文请求必须同时满足框选、评分和显式多选；不替调用方降级", async t => {
  await offline(t);
  const input = ["包装照片", { file: "absent.png" }];
  const issues = { choice: "哪些问题？", limit: 2, options: { wet: "潮湿", torn: "撕裂", open: "拆封" } };
  const questions = { damage: { score: "受损程度" }, box: { locate: "缺口", media: "image" }, issues };
  const denied = await match({ input, questions });
  assert.deepEqual(denied.matches, []);
  assert.match(denied.excluded?.find(row => row.model === jev)?.reason ?? "", /issues.*fallback/);
  const request = { input, questions: { ...questions, issues: { ...issues, fallback: "boolean" } } };
  const { matches } = await match(request);
  assert.ok(matches.some(row => row.model === jev));
  assert.ok(!matches.some(row => row.model === gemini));
  for (const row of matches) {
    assert.equal(row.upstreamQuestions, 5);
    assert.deepEqual(Object.keys(row.conversions), ["issues"]);
    assert.equal(row.conversions.issues.method, "boolean");
  }
  assert.deepEqual((await match({ ...request, filter: { native: true } })).matches, []);
  assert.deepEqual((await match({ ...request, input: [...input, { file: "second.png" }] })).matches, []);
});

test("整份匹配按实际定位方式和协议窗口筛选，原生提取仍检查字段类型", async t => {
  await parameters(t);
  const input = "周二送达。外包装破损。";
  const request = { input, questions: { evidence: { locate: "破损" } } };
  const { matches: native } = await match({ ...request, filter: { native: true } });
  assert.ok(native.some(row => row.model === "cloudflare/clairic"));
  assert.ok(!native.some(row => row.model === gemini));
  const { matches: routed } = await match({ ...request, filter: { format: "vercel", context: 53, native: false } });
  assert.partialDeepStrictEqual(routed, [{
    model: gemini, format: "vercel", contextTokens: 53, conversions: { evidence: { method: "choice" } },
  }]);
  assert.equal(routed.length, 1);
  const numeric = await match({ input, questions: { total: { extract: "总价", type: "number" } } });
  assert.ok(numeric.matches.some(row => row.model === "cloudflare/clairic"));
  assert.ok(!numeric.matches.some(row => row.model === "scaledown/extract"));
});

test("即使窗口已排除全部路线，匹配也要区分空结果和无效题目", async t => {
  await offline(t);
  const request = { input: "订单", filter: { context: 1 } };
  const result = await match({ ...request, questions: { done: { boolean: "已签收？" } } });
  assert.deepEqual(result.matches, []);
  assert.match(result.reason ?? "", /filter.context/);
  // 无效题目须先于读取快照失败。
  process.env.SYSTEM_ONE_MODELS_SNAPSHOT = "relative.json";
  const check = (question: object) => match({ ...request, questions: { q: question } });
  await assert.rejects(check({ score: "受损程度", range: [10, 0] }), /q.*递增/);
  await assert.rejects(check({ estimate: "总额", range: [1, 1] }), /q.*递增/);
  await assert.rejects(check({ locate: "签收", ranges: { start: [0, 1] } }), /q.*唯一目标/);
  await assert.rejects(match({
    ...request, input: [{ file: "clip.mp4" }], questions: { q: { locate: "签收" } },
  }), /q.*ranges/);
});

test("显式粒度仅匹配候选定位，同份文字中两种粒度的题数与转换互不影响", async t => {
  await offline(t);
  const result = await match({
    input: "已签收。包装破损。",
    questions: {
      evidence: { locate: "损坏", granularity: "part" },
      all: { locate: "签收", limit: 2, fallback: "boolean", threshold: 0.7 },
    },
  });
  assert.ok(result.matches.some(row => row.model === gemini));
  assert.ok(!result.matches.some(row => row.model === "cloudflare/clairic"));
  for (const row of result.matches) {
    assert.partialDeepStrictEqual(row, {
      upstreamQuestions: 3,
      conversions: { evidence: { method: "choice", candidates: 2 }, all: { method: "boolean", threshold: 0.7 } },
    });
  }
});
