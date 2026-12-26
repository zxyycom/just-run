import assert from "node:assert/strict";
import { open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv } from "ajv";
import * as v from "valibot";
import { inspect } from "@just-run/system-one/inspect";
import execute, { type DecisionRequest } from "../src/action.ts";
import { prepare } from "../src/plan.ts";
import { example, examples, questionSchema, resultSchema } from "../src/discovery.ts";
import { workspace } from "./offline.ts";

const vercel = { ...examples.boolean, via: { $send: {} } };
const clairic = { ...examples.estimate, via: vercel.via };
const drex = "nace-ai/drex-max-v2";
const levels = ["无", "轻微", "严重"];
const rubric = { score: "破损程度", levels };
const pick = { choice: "客户", options: { a: "Alice", b: "Bob", c: "Carol" } };

async function decide(request: unknown, answers: object, metadata: object = {}) {
  const sent: DecisionRequest[] = [];
  const result = await execute(request, async wire => {
    sent.push(wire);
    return { answers, ...metadata };
  });
  assert.equal(sent.length, 1);
  return { ...result, wire: sent[0] };
}

test("七类示例的题目与实际答案匹配各自 Schema，拒答通用，费用不能为负", async () => {
  const replies = {
    boolean: { type: "boolean", probability: 0 },
    choice: { type: "choice", choice: "tuesday" },
    score: { type: "score", score: 1 },
    locate: { type: "choice", choice: "none" },
    extract: { type: "extract_number", value: null },
    estimate: { type: "extract_estimate", value: 12 },
    forecast: { type: "extract_forecast", value: [1, 2] },
  } satisfies Record<keyof typeof examples, object>;
  const inputs = new Ajv({ ownProperties: true });
  const results = new Ajv({ strict: true });
  const validate = results.compile(resultSchema());
  for (const [kind, answer] of Object.entries(replies)) {
    const question = inputs.compile(questionSchema({ kind }));
    for (const [other, sample] of Object.entries(examples)) {
      assert.equal(question(Object.values(sample.questions)[0]), kind === other, kind + " / " + other);
    }
    const data = example({ kind });
    const [id] = Object.keys(data.questions);
    const result = await execute(data, async () => ({ answers: { [id]: answer }, truncated: false }));
    assert.ok(validate(result), results.errorsText(validate.errors));
    const one = results.compile(resultSchema({ kind }));
    assert.ok(one(result.answers[id]), results.errorsText(one.errors));
    assert.ok(one({ type: "refusal" }));
    assert.ok(!one(kind === "boolean" ? replies.choice : replies.boolean));
    if (kind === "boolean") {
      assert.ok(!one({ type: "boolean", probability: 2 }));
      assert.ok(!validate({ ...result, usage: { ...result.usage, costUsd: -1 } }));
    }
  }
});

test("时间定位的单题契约区分必需的 ranges；诊断指向实际题目字段", () => {
  const timed = { locate: "何时签字？", media: "video" };
  const validate = new Ajv().compile(questionSchema({ kind: "locate" }));
  assert.ok(validate({ ...timed, ranges: { start: [0, 2] } }));
  assert.ok(!validate(timed));
  assert.throws(() => inspect({
    ...vercel, questions: { "a/b": { choice: "状态", options: { arrived: "到了" } } },
  }), /questions\.a\/b\.options.*2/);
});

test("预检区分输入与定位能力，限制未登记的协议和型号", () => {
  const jev = "typesafe/jev-1.16";
  const photo = { ...vercel, input: [{ file: "a.png" }], questions: { spot: { locate: "破损处" } } };
  assert.throws(() => inspect(photo), /定位/);
  assert.throws(() => inspect({ ...photo, model: jev }), /协议/);
  assert.throws(() => inspect({ ...vercel, model: drex, input: [{ file: "a.wav" }] }), /audio/);
  const model = "test/unknown";
  assert.equal(inspect({ ...vercel, model }).capability, "unverified");
  assert.throws(() => inspect({ ...vercel, model, input: photo.input }), /纯文本/);
  assert.throws(() => inspect({ ...vercel, model, questions: { q: { locate: "原文" } } }), /locate/);
});

test("同协议切换供应商和账户只改变路由，不改正文或携带认证", async () => {
  const reply = { arrived: { type: "boolean", probability: 1 } };
  const { wire } = await decide(vercel, reply);
  const other = await decide({ ...vercel, provider: "other", account: "alias" }, reply);
  assert.equal(wire.provider, "vercel");
  assert.equal(Object.hasOwn(wire, "account"), false);
  assert.deepEqual(other.wire, { ...wire, provider: "other", account: "alias" });
  assert.deepEqual(wire.headers, {
    "ai-model-id": vercel.model,
    "ai-decision-model-specification-version": "4",
    "ai-gateway-protocol-version": "0.0.1",
  });
  assert.throws(() => inspect({ ...vercel, account: "" }), /account/);
});

test("同一原分支持等级、线性与概率加权三种标尺；零用量与费用不等于缺失", async () => {
  const score = { type: "score", score: 1.5, probabilities: { 0: 0, 1: 0.5, 2: 0.5 } };
  const questions = {
    plain: rubric, linear: { ...rubric, range: [0, 100] }, weighted: { ...rubric, values: [0, 20, 100] },
    authorized: { boolean: "已授权？" },
  };
  const result = await decide({ ...vercel, questions }, {
    plain: score, linear: score, weighted: score, authorized: { type: "boolean", probability: 0 },
  }, { usage: { inputTokens: 11, outputTokens: 0 }, providerMetadata: { gateway: { cost: "0" } } });
  assert.partialDeepStrictEqual(result.wire.body.questions, { weighted: { criteria: levels } });
  assert.partialDeepStrictEqual(result.answers, {
    plain: { score: 1.5 }, linear: { score: 75 }, weighted: { score: 60, rawScore: 1.5 },
    authorized: { probability: 0 },
  });
  assert.deepEqual(result.usage, { inputTokens: 11, outputTokens: 0, costUsd: 0 });
});

test("费用取自对应协议，负费用及溢出的十进制金额在解码时失败", async () => {
  const metadata = { usage: { cost: 7 }, providerMetadata: { gateway: { cost: "0.25" } } };
  const openrouter = { ...vercel, format: "openrouter", model: drex };
  const boolean = { arrived: { type: "boolean", probability: 1 } };
  const noul = { arrived: { type: "noul", noul: 1 } };
  assert.equal((await decide(vercel, boolean, metadata)).usage.costUsd, 0.25);
  assert.equal((await decide(openrouter, noul, metadata)).usage.costUsd, 7);
  await assert.rejects(decide(openrouter, noul, { usage: { cost: -1 } }), /决策响应格式错误/);
  await assert.rejects(decide(vercel, boolean, { providerMetadata: { gateway: { cost: "1e999" } } }), /决策响应格式错误/);
});

test("消费方修改一次评分的等级，不影响下一次的默认标尺", async () => {
  const score = () => decide(examples.score, { damage: { type: "score", score: 1 } });
  const first = (await score()).answers.damage;
  assert.ok(first.type === "score");
  const levels = [...first.levels];
  first.levels[0] = "调用方自定义的等级";
  const next = (await score()).answers.damage;
  assert.ok(next.type === "score");
  assert.deepEqual(next.levels, levels);
});

test("拒绝歧义题干、非法标尺和未授权的独立判断", async t => {
  const check = (q: object, model: string = vercel.model) => inspect({ ...vercel, model, questions: { q } });
  assert.throws(() => check({ boolean: "a", score: "b" }), /题型/);
  assert.throws(() => check({ ...rubric, levels: ["a", "a"] }), /levels/);
  assert.throws(() => check({ ...rubric, values: [1, 2] }), /数量/);
  assert.throws(() => check({ ...rubric, range: [10, 1] }), /递增/);
  assert.throws(() => check({ ...rubric, range: [0, 1], values: [1, 2, 3] }), /互斥/);
  assert.throws(() => check({ ...pick, multiple: true }), /questions\.q/);
  for (const limit of [0, 1.5]) assert.throws(() => check({ ...pick, limit }), /limit/);
  const send = t.mock.fn(async () => ({}));
  const data = { ...vercel, questions: { q: { ...pick, limit: 2 } } };
  await assert.rejects(execute(data, send), /fallback/);
  assert.equal(send.mock.callCount(), 0);
  const many = { ...pick, limit: 2, fallback: "boolean" };
  assert.throws(() => check(many, "test/unknown"), /多选/);
  assert.throws(() => check({ ...many, threshold: 1.1 }), /threshold/);
});

test("拒绝非法评分分布、未知选项和位置；区分拒答与缺失的用量", async () => {
  const run = (q: object, answer: object) => decide({ ...vercel, questions: { q } }, { q: answer });
  const score = { type: "score", score: 1 };
  const weighted = { ...rubric, values: [0, 20, 100] };
  await assert.rejects(run(weighted, score), /概率/);
  await assert.rejects(run(weighted, { ...score, probabilities: { 0: 0, 1: 0.5, 3: 0.5 } }), /概率/);
  await assert.rejects(run(weighted, { ...score, probabilities: { 0: 0, 1: 0.5, 2: 0.1 } }), /概率/);
  await assert.rejects(run(pick, { type: "choice", choice: "other" }), /选项/);
  await assert.rejects(run(pick, { type: "choice", choice: "a", probabilities: { other: 1 } }), /选项/);
  await assert.rejects(run({ locate: "姓名" }, { type: "choice", choice: "s99" }), /位置/);
  const result = await run({ boolean: "有效？" }, { type: "refusal" });
  assert.deepEqual(result.answers.q, { type: "refusal" });
  assert.deepEqual(result.usage, { costUsd: null, inputTokens: null, outputTokens: null });
});

test("判断题拒绝另一协议的合法概率，不把 boolean 与 noul 混用", async () => {
  const data = { ...vercel, model: drex };
  await assert.rejects(decide(data, { arrived: { type: "noul", noul: 0.6 } }), /arrived.*题型/);
  await assert.rejects(decide({ ...data, format: "openrouter" }, {
    arrived: { type: "boolean", probability: 0.6 },
  }), /arrived.*题型/);
});

test("缺省和 limit: 1 都保持单选，即使允许独立判断", async () => {
  const questions = { plain: pick, explicit: { ...pick, limit: 1, fallback: "boolean" } };
  const reply = { type: "choice", choice: "a" };
  const result = await decide({ ...vercel, questions }, { plain: reply, explicit: reply });
  const expected = { type: "choice", instructions: pick.choice, criteria: pick.options };
  assert.deepEqual(result.wire.body.questions, { plain: expected, explicit: expected });
  assert.deepEqual(result.answers, { plain: reply, explicit: reply });
});

test("多选只发一次，避开业务题名，按概率排序、包含下限、截断且不补齐", async t => {
  const many = { ...pick, limit: 2, fallback: "boolean" };
  const questions = { so1: { boolean: "已签收？" }, people: many, high: { ...many, threshold: 0.9 } };
  const data = { ...vercel, questions };
  assert.partialDeepStrictEqual(inspect(data), { candidates: 6, upstreamQuestions: 7 });
  const send = t.mock.fn(async ({ body }: DecisionRequest) => {
    const schema = v.object({ type: v.literal("boolean"), instructions: v.string() });
    const items = v.parse(v.record(v.string(), schema), body.questions);
    const answers: Record<string, { type: "boolean"; probability: number }> = {};
    for (const [id, { instructions }] of Object.entries(items)) {
      const probability = instructions.includes("Alice") ? 0.5 : instructions.includes("Bob") ? 0.9
        : instructions.includes("Carol") ? 0.8 : 0;
      answers[id] = { type: "boolean", probability };
    }
    return { answers };
  });
  const { answers } = await execute(data, send);
  assert.equal(send.mock.callCount(), 1);
  const probabilities = { a: 0.5, b: 0.9, c: 0.8 };
  assert.deepEqual(answers, {
    so1: { type: "boolean", probability: 0 },
    people: { type: "choice", source: "boolean", probabilities, choices: ["b", "c"], limited: true },
    high: { type: "choice", source: "boolean", probabilities, choices: ["b"], limited: false },
  });
});


test("按句与按项共用一份材料；重复句的 UTF-16 位置和预检字节数均可核对", async () => {
  const text = "📦已签收。数量有误！\r\n  数量有误！  ";
  const questions = {
    last: { locate: "最后一次报错" }, part: { locate: "报错段落", granularity: "part" },
  };
  for (const format of ["vercel", "openrouter"]) {
    const input = format === "vercel" ? ["说明：", text] : text;
    const data = { ...vercel, model: drex, format, input, questions };
    const check = inspect(data);
    const array = Array.isArray(input);
    assert.equal(check.candidates, array ? 8 : 6);
    const { answers, wire } = await decide(data, {
      last: { type: "choice", choice: array ? "s4" : "s3" },
      part: { type: "choice", choice: array ? "p2" : "p1" },
    });
    const json = JSON.stringify(wire.body);
    assert.equal(check.requestBytes, Buffer.byteLength(json));
    assert.equal(json.match(/数量有误/g)?.length, 2);
    const material = JSON.stringify(wire.body.stateParts ?? wire.body.state);
    assert.match(material, array ? /s4.*数量有误/ : /s3.*数量有误/);
    assert.match(material, array ? /p2.*📦/ : /p1.*📦/);
    const part = array ? 1 : 0;
    const quote = "数量有误！";
    const start = text.lastIndexOf(quote);
    assert.partialDeepStrictEqual(answers, {
      last: { location: { part, start, end: start + quote.length, quote } },
      part: { location: { part, start: 0, end: text.trimEnd().length, quote: text.trimEnd() } },
    });
  }
});

test("音视频定位要求唯一来源和不重叠的区间；唯一来源可自动推断", () => {
  const audio = { file: "s.wav" };
  const video = { file: "v.mp4" };
  const q = { locate: "第一次敲门", ranges: { early: [0, 2.5] } };
  const plan = (input: object[], question: object) => prepare({ ...vercel, input, questions: { q: question } });
  assert.throws(() => plan([audio, video], q), /media/);
  assert.throws(() => plan([audio, audio], { ...q, media: "audio" }), /唯一/);
  assert.throws(() => plan([video], { ...q, media: "audio" }), /唯一/);
  assert.throws(() => plan([video], { locate: q.locate }), /ranges/);
  assert.throws(() => plan([audio], { ...q, ranges: { ...q.ranges, late: [2, 4] } }), /重叠/);
  assert.throws(() => plan([{ file: "a.jpg" }], { locate: "姓名", media: "text" }), /文字/);
  for (const [media, file] of Object.entries({ audio, video })) {
    const answers = plan([file], q).decodeAnswers({ q: { type: "choice", choice: "early" } });
    assert.partialDeepStrictEqual(answers.q, { media, location: { startSeconds: 0, endSeconds: 2.5 } });
  }
});

test("Vercel 按原序编码附件；文本保留原项号，音视频按秒定位或返回 null", async t => {
  const { dir } = await workspace(t);
  const files = [
    ["a.wav", "audio/wav", "RIFF0000WAVE"], ["b.mp4", "video/mp4", "0000ftyp"],
    ["c.pdf", "application/pdf", "%PDF-1.7"], ["d.png", "image/png", "\x89PNG\r\n\x1a\n"],
  ];
  for (const [file, , bytes] of files) await writeFile(join(dir, file), bytes, "latin1");
  const input = [...files.map(([file]) => ({ file })), "  包装完好。"];
  const find = { locate: "签字", media: "video", ranges: { first: [0, 3], last: [3, 7] } };
  const questions = {
    find, sound: { ...find, media: "audio", locate: "开门" }, absent: { ...find, locate: "盖章" },
    note: { locate: "包装说明", media: "text" },
  };
  const data = { ...vercel, input, questions };
  assert.equal(inspect(data).requestBytes, null);
  const { answers, wire } = await decide(data, {
    find: { type: "choice", choice: "last" }, absent: { type: "choice", choice: "none" },
    sound: { type: "choice", choice: "first", probabilities: { first: 0.7, last: 0.2, none: 0.1 } },
    note: { type: "choice", choice: "s1" },
  });
  const timed = v.object({ type: v.literal("choice"), criteria: v.record(v.string(), v.string()) });
  const sent = v.parse(v.object({ find: timed, sound: timed }), wire.body.questions);
  assert.match(sent.find.criteria.last, /视频.*3\D+7/);
  assert.match(sent.sound.criteria.first, /音频.*0\D+3/);
  const parts = wire.body.stateParts;
  assert.ok(Array.isArray(parts));
  assert.deepEqual(parts.slice(0, files.length), files.map(([, mediaType, bytes]) => ({
    type: "file", mediaType, data: { type: "data", data: Buffer.from(bytes, "latin1").toString("base64") },
  })));
  assert.partialDeepStrictEqual(answers, {
    find: { media: "video", location: { startSeconds: 3, endSeconds: 7 } },
    absent: { choice: "none", location: null },
    sound: { media: "audio", probabilities: { first: 0.7 }, location: { startSeconds: 0, endSeconds: 3 } },
    note: { media: "text", location: { part: 4, start: 2, end: 7, quote: "包装完好。" } },
  });
});

test("OpenRouter 单图编码、框选与独立存在概率", async t => {
  const { dir } = await workspace(t);
  await writeFile(join(dir, "a.jpg"), Buffer.from([0xff, 0xd8, 0xff]));
  const box = { left: 0.1, right: 0.6, top: 0.2, bottom: 0.8 };
  const data = {
    ...vercel, format: "openrouter", model: "typesafe/jev-1.16", input: [{ file: "a.jpg" }],
    questions: { visible: { boolean: "可见？" }, spot: { locate: "目标位置" } },
  };
  const { wire, answers, usage } = await decide(data, {
    spot: { type: "box", box, confidence: 0.97 }, visible: { type: "noul", noul: 0.12 },
  }, { usage: { cost: 0 } });
  assert.deepEqual(wire.body.state, [{ type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/" } }]);
  assert.partialDeepStrictEqual(wire.body.questions, { spot: { type: "box" }, visible: { type: "noul" } });
  assert.partialDeepStrictEqual(answers, {
    spot: { type: "locate", media: "image", source: "box", location: box, confidence: 0.97 },
    visible: { type: "boolean", probability: 0.12 },
  });
  assert.equal(usage.costUsd, 0);
});

test("离线检查指出附件摘要出错的位置，拒绝错误长度、非十六进制和非字符串", () => {
  for (const sha256 of ["a".repeat(63), "g".repeat(64), 123]) {
    const input = ["订单", { file: "absent.pdf", sha256 }];
    assert.throws(() => inspect({ ...vercel, input }), /input\.1\.sha256/);
  }
});

test("路径越界与伪造文件头在发送前阻断", async t => {
  const { dir } = await workspace(t);
  await writeFile(join(dir, "bad.wav"), "not audio");
  const send = t.mock.fn(async () => ({}));
  const run = (file: string) => execute({ ...vercel, input: [{ file }] }, send);
  await assert.rejects(run("../a.png"), /越出/);
  await assert.rejects(run("bad.wav"), /文件头/);
  await assert.rejects(run("private-name.png"), /^(?!.*private-name).*附件/s);
  assert.equal(send.mock.callCount(), 0);
});

test("单件各自达标但合计超出 64 MiB 时不发送", async t => {
  const { dir } = await workspace(t);
  await writeFile(join(dir, "first.pdf"), "%PDF-1.7");
  {
    await using handle = await open(join(dir, "full.pdf"), "w");
    await handle.writeFile("%PDF-1.7");
    await handle.truncate(64 * 1024 * 1024);
  }
  const send = t.mock.fn(async () => ({}));
  const input = [{ file: "first.pdf" }, { file: "full.pdf" }];
  await assert.rejects(execute({ ...vercel, input }, send), /64 MiB/);
  assert.equal(send.mock.callCount(), 0);
});

test("原生多段优先，不改变原文；码点转 UTF-16，置信度同步截断，错位拒绝", async () => {
  const input = "📦甲、乙、丙";
  const data = { ...clairic, input };
  const questions = {
    names: { extract: "姓名", limit: 2 }, hit: { locate: "姓名", limit: 2, fallback: "boolean" },
  };
  const result = await decide({ ...data, questions }, {
    names: { type: "multi_extract_text", value: ["甲", "乙", "丙"], confidences: [0.9, 0.8, 0.7] },
    hit: { type: "multi_extract_text", value: ["甲", "乙"], spans: [[1, 2], [3, 4]] },
  }, { truncated: true });
  assert.equal(result.wire.body.state, input);
  assert.throws(() => inspect({
    ...data, questions: { hit: { ...questions.hit, threshold: 0.5 } },
  }), /threshold/);
  assert.partialDeepStrictEqual(result.wire.body.questions, { hit: { type: "multi_extract_text" } });
  assert.equal(result.truncated, true);
  const { names, hit } = result.answers;
  assert.ok(names.type === "extract" && hit.type === "locate" && "locations" in hit);
  assert.equal(names.limited, true);
  assert.deepEqual(names.value, ["甲", "乙"]);
  assert.deepEqual(names.confidences, [0.9, 0.8]);
  assert.deepEqual(hit.locations, [
    { part: 0, start: 2, end: 3, quote: "甲" }, { part: 0, start: 4, end: 5, quote: "乙" },
  ]);
  await assert.rejects(decide({ ...data, questions: { bad: { locate: "姓名" } } }, {
    bad: { type: "extract_text", value: "甲", span: [3, 4] },
  }), /位置与原文/);
});

test("估计、预测和数字提取区分零与缺失；拒绝混题、逆序范围和错误长度", async () => {
  const est = { estimate: "数量", range: [0, 10] };
  const trend = { forecast: "数量", range: [0, 10], horizon: 2, interval: "day" };
  const run = (questions: object) => decide({ ...clairic, questions }, {
    est: { type: "extract_estimate", value: 0, mean: 0.5 },
    trend: { type: "extract_forecast", value: [0, 4], p90: [2, 5] },
    vals: { type: "multi_extract_number", value: [0, 3] },
    missing: { type: "extract_number", value: null, p_null: 0.99 },
  });
  assert.throws(() => inspect({ ...vercel, questions: { est } }), /estimate/);
  assert.throws(() => inspect({ ...clairic, questions: { est, q: { boolean: "有效？" } } }), /决策题/);
  assert.throws(() => inspect({ ...clairic, questions: { est: { ...est, range: [10, 0] } } }), /递增/);
  const result = await run({
    est, trend, vals: { extract: "数量", type: "number", limit: 3 }, missing: { extract: "重量", type: "number" },
  });
  const schema = v.record(v.string(), v.object({ criteria: v.optional(v.unknown()) }));
  const sent = v.parse(schema, result.wire.body.questions);
  assert.deepEqual(sent.est.criteria, { min: 0, max: 10 });
  assert.partialDeepStrictEqual(result.answers, {
    est: { value: 0, mean: 0.5 }, trend: { value: [0, 4], p90: [2, 5] },
    vals: { value: [0, 3] }, missing: { value: null, p_null: 0.99 },
  });
  await assert.rejects(run({ trend: { ...trend, horizon: 3 } }), /序列长度/);
  await assert.rejects(decide({ ...clairic, questions: { trend } }, {
    trend: { type: "extract_forecast", value: [0, 4], p90: [2] },
  }), /序列长度/);
});
