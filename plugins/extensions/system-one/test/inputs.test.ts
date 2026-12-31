import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { object, type Json } from "../../../contracts/model.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { loadActions } from "../../../local/requests.ts";
import { inspectMedia } from "../src/action.ts";
import { offline } from "./offline.ts";

function stored(file: string) {
  using db = new DatabaseSync(file, { readOnly: true });
  const rows = db.prepare("SELECT * FROM system_one_requests").all();
  return rows.map(row => ({
    ...row, attemptId: row.attempt_id, textBytes: row.text_bytes, attachmentBytes: row.attachment_bytes,
    requestBytes: row.request_bytes, usage: { inputTokens: row.input_tokens, outputTokens: row.output_tokens, costUsd: row.cost_usd },
  }));
}

test("按事前号码在本地分组：换图、等长换题、加字和拆题的预检、回调与写库逐笔一致", async t => {
  const { dir } = await offline(t);
  const database = join(dir, "metrics.sqlite");
  const small = Buffer.from("ffd8ff00", "hex"), large = Buffer.from("ffd8ff01020304", "hex");
  await writeFile(join(dir, "small.jpg"), small);
  await writeFile(join(dir, "large.jpg"), large);
  const { registry } = await loadActions(join(import.meta.dirname, "../examples/offline/jr.yaml"));
  const events: Json[] = [];
  registry.set("observe", { version: "local", plugin: { default: event => {
    events.push(event);
    return null;
  } } });
  const send = t.mock.fn((wire: Json) => {
    assert.ok(object(wire) && object(wire.body) && object(wire.body.questions));
    return { answers: Object.fromEntries(Object.keys(wire.body.questions).map(id => [id, { type: "noul", noul: 1 }])) };
  });
  registry.set("send", { version: "local", plugin: { default: send } });
  const runtime = createRuntime(registry);
  const model = "typesafe/jev-1.16";
  const prompt = "包裹已送达吗？";
  const samples = [
    { group: "local-delivery", image: small, question: prompt, text: 36 },
    { group: "local-return", image: small, question: "包裹已退回吗？", text: 36 },
    { group: "local-delivery", image: large, question: prompt, text: 36 },
    { group: "local-long", image: small, question: "包裹已送达了吗？", text: 39 },
    // 每个候选实际包含 119 字节固定指令和换行、21 字节题面、6 字节说明。原题不再另加。
    { group: "local-split", image: small, question: prompt, text: 15 + 2 * (119 + 21 + 6), split: true },
  ];
  const usage = { inputTokens: null, outputTokens: null, costUsd: null };
  const candidate = {
    type: "noul", instructions: "Question: 包裹已送达吗？\nCandidate: 送达\n" +
      "Is this candidate one of the correct answers to the question? Other answers may also be correct.",
  };
  for (const target of ["onAttempt", "SQLite"]) {
    const book = new Map<string, { group: string; textBytes: number; attachmentBytes: number; requestBytes: number }>();
    for (const { group, image, question, text, split } of samples) {
      const attemptId = randomUUID();
      const file = image === small ? "small.jpg" : "large.jpg";
      const images = split ? [{ file }, { file }] : [{ file }];
      const request = {
        model, format: "openrouter", details: true, attemptId, via: { $send: {} },
        ...(target === "onAttempt" && { onAttempt: { $observe: {} } }),
        input: ["查看标记。", ...images],
        questions: { parcel: split
          ? { choice: question, options: { a: "送达", b: "送达" }, limit: 2, fallback: "boolean" }
          : { boolean: question } },
      };
      const body = {
        model, state: ["查看标记。", ...images.map(() => ({
          type: "image_url", image_url: { url: "data:image/jpeg;base64," + image.toString("base64") },
        }))],
        questions: split ? { so1: candidate, so2: candidate } : { parcel: { type: "noul", instructions: question } },
      };
      const sizes = {
        textBytes: text, attachmentBytes: image.length * images.length, requestBytes: Buffer.byteLength(JSON.stringify(body)),
      };
      book.set(attemptId, { group, ...sizes });
      const run = (action: string) => runtime.run(expand({ run: { [action]: request } }, registry), action + attemptId);
      const before = send.mock.callCount();
      const [checked] = await run("$system-one.check-media");
      assert.partialDeepStrictEqual(checked.result, { ...sizes, upstreamQuestions: split ? 2 : 1 });
      assert.equal(send.mock.callCount(), before);
      const [sent] = await run("$system-one");
      assert.partialDeepStrictEqual(sent.result, { attemptId, usage });
      assert.equal(send.mock.callCount(), before + 1);
      assert.deepEqual(send.mock.calls.at(-1)?.arguments[0], {
        provider: "openrouter", path: "api/v1/decisions", headers: {}, body,
      });
    }
    assert.equal(existsSync(database), target === "SQLite");
    assert.equal(events.length, samples.length);
    const records = target === "onAttempt" ? events : stored(database);
    assert.doesNotMatch(JSON.stringify(records), /local-|\.jpg|查看|包裹|送达|parcel|base64|answers|image_url|\/9j\//);
    const groups = [];
    for (const event of records) {
      assert.ok(object(event) && typeof event.attemptId === "string");
      const saved = book.get(event.attemptId);
      assert.ok(saved);
      const { group, ...sizes } = saved;
      assert.partialDeepStrictEqual(event, { ...sizes, usage });
      groups.push(group);
      book.delete(event.attemptId);
    }
    assert.deepEqual(groups.sort(), ["local-delivery", "local-delivery", "local-long", "local-return", "local-split"]);
  }
});

test("两种协议只计实际内容：转义前文字、同文选项、判断说明、默认等级及定位标记", async t => {
  await offline(t);
  for (const format of ["vercel", "openrouter"]) {
    const request = { format, model: "nace-ai/drex-max-v2", details: true };
    const native = await inspectMedia({
      ...request, input: '汉🧪\n"', questions: {
        opts: { choice: '题"\\', options: { unit: "选", interval: "选" } },
        yes: { boolean: "到", criteria: { true: "是", false: "否" } },
        grade: { score: "好" },
      },
    });
    assert.equal(native.textBytes, 9 + (5 + 6) + (3 + 6) + (3 + 21));
    assert.equal(native.attachmentBytes, 0);
    const locate = await inspectMedia({
      ...request, input: ["甲。乙。", "丙。"], questions: {
        where: { locate: "哪句" }, also: { locate: "哪段", granularity: "part", limit: 2, fallback: "boolean" },
      },
    });
    // 材料共用五个标记；句选项含三标记及 none，段落拆题只含各自标记。
    assert.equal(locate.textBytes, (18 + 5 * 4) + (6 + 3 * 4 + 36) + 2 * (119 + 6 + 4));
  }
});

test("原生单段只计一次，数值题的单位和周期等结构参数不计为选项", async t => {
  await offline(t);
  const request = {
    format: "openrouter", model: "cloudflare/clairic", input: ["计"], questions: {
      price: { estimate: "价", range: [0, 100], unit: "分" },
      cost: { forecast: "额", horizon: 4, interval: "week", range: [1, 10], unit: "元" },
      q: { extract: "字" }, quote: { locate: "位" },
    },
  };
  const plain = await inspectMedia(request);
  assert.equal(Object.hasOwn(plain, "textBytes"), false);
  assert.partialDeepStrictEqual(await inspectMedia({ ...request, details: true }), {
    textBytes: 15, attachmentBytes: 0, requestBytes: plain.requestBytes,
  });
});
