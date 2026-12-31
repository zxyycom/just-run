import assert from "node:assert/strict";
import { hash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv } from "ajv";
import * as v from "valibot";
import { preflight } from "../../../schema/preflight.ts";
import { object, type Json } from "../../../contracts/model.ts";
import { loadActions } from "../../../local/requests.ts";
import { expand } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
import { inspect } from "@just-run/system-one/inspect";
import decide, { inspectMedia } from "../src/action.ts";
import { examples, singleExample } from "../src/discovery.ts";
import { commands } from "./cli.ts";
import { runFile } from "../commands.ts";
import { checkFile } from "../file-command.ts";
import { defaultChannel, offline } from "./offline.ts";

const root = join(import.meta.dirname, "..");
const manifest = join(root, "jr.yaml");
const consumer = join(root, "examples/offline/jr.yaml");
const { model } = examples.boolean;
const via = { $offline: {} };
const answers = { arrived: { type: "boolean", probability: 1 } };

test("单次示例符合无 via 契约，默认检查不读附件或联网，仅 run <file> 发送一次", async t => {
  const { dir, requests } = await defaultChannel(t, { answers });
  const { query, invoke } = await commands(manifest, "system-one");
  const validate = new Ajv().compile(await query("schema"));
  const sample = await query("examples", "boolean");
  assert.ok(validate(sample));
  assert.ok(!validate({ ...sample, via }));
  assert.ok(!validate({ ...sample, onAttempt: { $offline: {} } }));
  const file = join(dir, "input.json");
  await writeFile(file, JSON.stringify({ ...sample, input: [{ file: "absent.png" }] }));
  const checked = await query(file);
  assert.ok(!Object.hasOwn(checked, "questionPlan"));
  assert.partialDeepStrictEqual(checked, {
    mode: "check", media: ["image/png"], upstreamQuestions: 1,
  });
  for (const args of [["run"], [file, "--run"], ["models", "--run"]]) {
    assert.equal((await invoke(...args)).exitCode, 2);
  }
  assert.deepEqual(await requests(), []);
  await writeFile(file, JSON.stringify(sample));
  const sent = await query("run", file);
  assert.ok(!Object.hasOwn(sent, "timing"));
  assert.partialDeepStrictEqual(sent, { model, via: "$send", answers });
  const wires = await requests();
  assert.equal(wires.length, 1);
  assert.partialDeepStrictEqual(wires[0], {
    path: "v4/ai/decision-model", provider: "vercel", headers: { "ai-model-id": model },
  });
});

test("严格模式在两种检查和发送前阻断未知型号", async t => {
  const { dir } = await offline(t);
  const { invoke } = await commands(manifest, "system-one");
  const path = join(dir, "check.json");
  const sample = { ...singleExample({ kind: "boolean" }), model: "example/typo", strict: true };
  await writeFile(path, JSON.stringify(sample));
  for (const args of [[path], ["check-media", path], ["run", path]]) {
    const result = await invoke(...args);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /未登记|未收录/);
  }
});

test("预检后同名同长度换件：CLI 和 JR 在转发整份请求前按摘要拒绝", async t => {
  const { dir, requests } = await defaultChannel(t, { answers });
  const { query, invoke } = await commands(manifest, "system-one");
  const file = join(dir, "pinned.json");
  const source = join(dir, "proof.pdf");
  const original = "%PDF-1.7";
  const sha256 = hash("sha256", original, "hex").toUpperCase();
  const request = {
    ...singleExample({ kind: "boolean" }),
    input: [{ file: "cover.pdf" }, "订单", { file: "proof.pdf", sha256 }],
  };
  await writeFile(file, JSON.stringify(request));
  assert.equal((await query(file)).requestBytes, null);
  await writeFile(join(dir, "cover.pdf"), "%PDF-1.5");
  await writeFile(source, original);
  const checked = await query("check-media", file);
  assert.equal(checked.attachmentBytes, 16);
  assert.ok(!Object.hasOwn(checked, "textBytes"));
  assert.ok(!JSON.stringify(checked).includes(sha256));
  const { registry } = await loadActions(consumer);
  const tasks = expand({ run: { "$system-one": { ...request, via } } }, registry);
  await writeFile(source, "%PDF-1.6");
  for (const mode of ["check-media", "run"]) {
    const result = await invoke(mode, file);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /input\[2\].*SHA-256 不符/);
    assert.doesNotMatch(result.stderr, /proof\.pdf|[a-f0-9]{64}/i);
  }
  await assert.rejects(createRuntime(registry).run(tasks, "changed-media"), /SHA-256 不符/);
  assert.deepEqual(await requests(), []);
  await writeFile(source, original);
  await query("run", file);
  const wires = await requests();
  assert.equal(wires.length, 1);
  assert.doesNotMatch(JSON.stringify(wires[0].body), /sha256|[a-f0-9]{64}/i);
});

test("附件检查与执行共用编码；仅显式发送，统计按 UTF-8 JSON 计量", async t => {
  const reply = { answers, model: "模拟响应" };
  const { dir, requests } = await defaultChannel(t, reply);
  const { query, invoke } = await commands(manifest, "system-one");
  const file = join(dir, "request.json");
  const pdf = join(dir, "note.pdf");
  const request = {
    ...singleExample({ kind: "boolean" }), strict: true, details: true, input: ["订单", { file: "note.pdf" }],
  };
  await writeFile(file, JSON.stringify(request));
  assert.equal((await query(file)).requestBytes, null);
  assert.match((await invoke("check-media", file)).stderr, /找不到附件/);
  await writeFile(pdf, "not a pdf");
  assert.match((await invoke("check-media", file)).stderr, /文件头/);
  await writeFile(pdf, "%PDF-1.7");
  const check = await query("check-media", file);
  assert.partialDeepStrictEqual(check, {
    textBytes: 27, attachmentBytes: 8, questionPlan: { arrived: { method: "native", upstreamQuestions: 1 } },
  });
  const { registry } = await loadActions(consumer);
  const task = expand({ run: { "$system-one.check-media": { ...request, via } } }, registry);
  const [row] = await createRuntime(registry).run(task, "media");
  assert.deepEqual(row.result, { ...check, via: "$offline" });
  assert.deepEqual(await requests(), []);
  const sent = await query("run", file);
  const wires = await requests();
  assert.equal(wires.length, 1);
  assert.equal(check.requestBytes, Buffer.byteLength(JSON.stringify(wires[0].body)));
  assert.equal(sent.requestBytes, check.requestBytes);
  assert.equal(sent.responseBytes, Buffer.byteLength(JSON.stringify(reply)));
  assert.ok(Object.hasOwn(sent, "timing"));
  assert.ok(new Ajv().compile(await query("result"))(sent));
});

test("多段定位将 none 的排除条件传给每个候选，展开计划与实发题数一致", async t => {
  const { dir } = await offline(t);
  await writeFile(join(dir, "clip.mp4"), "0000ftyp");
  const none = "画面模糊也算未出现";
  const ranges = { first: [0, 1], last: [1, 2] };
  const sign = { locate: "签字", ranges, none, limit: 2, fallback: "boolean", threshold: 0.7 };
  const request = { ...examples.boolean, details: true, input: [{ file: "clip.mp4" }], questions: { sign } };
  const { questionPlan } = inspect(request);
  assert.ok(questionPlan);
  assert.deepEqual(questionPlan?.sign, {
    method: "boolean", limit: 2, threshold: 0.7, upstreamQuestions: 2, candidates: 3,
  });
  const checked = await inspectMedia(request);
  const reply = await decide(request, async ({ body }) => {
    const shape = v.record(v.string(), v.object({ type: v.literal("boolean"), instructions: v.string() }));
    const entries = Object.entries(v.parse(shape, body.questions));
    assert.equal(entries.length, questionPlan.sign.upstreamQuestions);
    // 纯视频无材料文字。逐项核对通道收到的完整指令，不另加原题或 none。
    assert.equal(checked.textBytes, entries.reduce((sum, [, item]) => sum + Buffer.byteLength(item.instructions), 0));
    return { answers: Object.fromEntries(entries.map(([id, question]) => {
      assert.ok(question.instructions.includes(none));
      return [id, { type: "boolean", probability: 0.6 }];
    })) };
  });
  assert.partialDeepStrictEqual(reply.answers, { sign: { type: "locate", locations: [] } });
});

test("按调用目录读文件；标准输入按字节限长，拒绝重复键、非法 UTF-8 和多文档", async t => {
  const { dir } = await offline(t);
  const first = JSON.stringify({ ...singleExample({ kind: "boolean" }), input: "包裹已送达。" });
  function command(...chunks: (Uint8Array | string)[]) {
    const cli = { cwd: dir, async *stdin() { yield* chunks; } };
    return { cli, signal: new AbortController().signal };
  }
  await writeFile(join(dir, "request.json"), first);
  const expected = await checkFile({ file: "request.json" }, command());
  const padding = Buffer.alloc(1024 * 1024 - Buffer.byteLength(first), " ");
  assert.deepEqual(await checkFile({ file: "-" }, command(first, padding)), expected);
  // 含中文的字符串按 UTF-8 计量；按字符数计量会漏掉这一个越界字节。
  await assert.rejects(runFile({ file: "-" }, command(first, padding, " ")), /1 MiB/);
  const invalid = ["a: 1\na: 2", "a: 1\n---\nb: 2", "a: &label 1\nb: *label", "a: !!int 1", "1: value"];
  for (const bad of [...invalid.map(text => Buffer.from(text)), Buffer.of(255)]) {
    await assert.rejects(runFile({ file: "-" }, command(bad)), /UTF-8/);
  }
});

test("读完标准输入的最后一块后取消，不能把有效文档当作检查成功", async t => {
  const { dir } = await offline(t);
  const controller = new AbortController();
  const cli = {
    cwd: dir,
    async *stdin() {
      yield JSON.stringify(singleExample({ kind: "boolean" }));
      controller.abort();
    },
  };
  await assert.rejects(checkFile({ file: "-" }, { cli, signal: controller.signal }), { name: "AbortError" });
});

test("单次文件不能注入动作、通道、执行开关或 JR 批次", async t => {
  const { dir, requests } = await defaultChannel(t, { answers });
  const { invoke } = await commands(manifest, "system-one");
  const file = join(dir, "invalid.json");
  const sample = singleExample({ kind: "boolean" });
  const invalid = [
    [{ via }, /via/],
    [{ onAttempt: { $offline: {} } }, /onAttempt/],
    [{ input: { $read: {} } }, /input/],
    [{ mode: "run" }, /未声明的字段/],
    [{ tasks: [] }, /global-jr preview/],
  ] as const;
  for (const [extra, diagnostic] of invalid) {
    await writeFile(file, JSON.stringify({ ...sample, ...extra }));
    for (const args of [[file], ["run", file]]) {
      const result = await invoke(...args);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, diagnostic);
    }
  }
  assert.deepEqual(await requests(), []);
});

test("单次文件和 JR 预检拒绝非小写 UUID v4 的尝试号，不回显输入或进入发送", async t => {
  const { dir, requests } = await defaultChannel(t, { answers });
  const { query, invoke } = await commands(manifest, "system-one");
  const { registry } = await loadActions(consumer);
  const validate = new Ajv({ strict: true }).compile(await query("schema"));
  const file = join(dir, "invalid.json");
  const id = randomUUID();
  const sample = { ...singleExample({ kind: "boolean" }), input: "private-input" };
  assert.ok(validate({ ...sample, attemptId: id }));
  for (const attemptId of [
    null, 1, "", "private-label", id + "\n", "A" + id.slice(1),
    id.slice(0, 14) + "7" + id.slice(15), id.slice(0, 19) + "f" + id.slice(20),
  ]) {
    const data = { ...sample, attemptId };
    assert.equal(validate(data), false);
    assert.throws(() => preflight(expand({ run: { "$system-one": { ...data, via } } }, registry), registry), /attemptId/);
    await writeFile(file, JSON.stringify(data));
    const rejected = await invoke("run", file);
    assert.equal(rejected.exitCode, 1);
    assert.match(rejected.stderr, /attemptId.*UUID v4/);
    assert.doesNotMatch(rejected.stderr, /private-/);
  }
  assert.deepEqual(await requests(), []);
  assert.equal(existsSync(join(dir, "metrics.sqlite")), false);
});

test("JR check 和 check-media 省略 via 时不返回通道；显式回调只校验绑定，不调用", async t => {
  const { dir } = await offline(t);
  await writeFile(join(dir, "note.pdf"), "%PDF-1.7");
  const { registry } = await loadActions(consumer);
  const callback = t.mock.fn(() => ({ answers }));
  registry.set("probe", { version: "local", plugin: { default: callback } });
  const runtime = createRuntime(registry);
  const request = { ...singleExample({ kind: "boolean" }), input: [{ file: "note.pdf" }] };
  for (const action of ["check", "check-media"]) {
    const tasks = (extra: object) => expand({ run: { ["$system-one." + action]: { ...request, ...extra } } }, registry);
    const [row] = await runtime.run(tasks({}), action);
    assert.partialDeepStrictEqual(row.result, action === "check"
      ? { mode: "check", requestBytes: null }
      : { mode: "check", attachmentBytes: 8 });
    assert.ok(object(row.result) && !Object.hasOwn(row.result, "via"));

    assert.throws(() => preflight(tasks({ via: { $missing: {} } }), registry), /未绑定/);
    assert.throws(() => preflight(tasks({ onAttempt: { $missing: {} } }), registry), /未绑定/);
    const bound = tasks({ via: { $probe: {} }, onAttempt: { $probe: {} } });
    const [checked] = await runtime.run(bound, action + "-bound");
    assert.partialDeepStrictEqual(checked.result, { via: "$probe" });
    assert.equal(callback.mock.callCount(), 0);
  }
});

test("JR 执行预检要求显式绑定 via，可选 onAttempt；两个回调都须用空对象占位", async t => {
  await offline(t);
  const { registry } = await loadActions(consumer);
  const check = (extra: object) => {
    const data = { ...singleExample({ kind: "boolean" }), ...extra };
    preflight(expand({ run: { "$system-one": data } }, registry), registry);
  };
  check({ via });
  check({ via, onAttempt: { $offline: {} } });
  assert.throws(() => check({ via, onAttempt: { $missing: {} } }), /未绑定/);
  assert.throws(() => check({ via, onAttempt: { $offline: { target: "x" } } }), /onAttempt/);
  assert.throws(() => check({}), /via/);
  assert.throws(() => check({ via: { $missing: {} } }), /未绑定/);
  assert.throws(() => check({ via: { $offline: { key: "x" } } }), /via/);
  assert.throws(() => check({ via: { ...via, $other: {} } }), /via/);
});

test("挂载后的帮助区分离线检查、读取附件和可能计费的发送", async t => {
  await offline(t);
  const { invoke } = await commands(join(root, "examples/review/jr.yaml"), "review", "judge");
  async function help(...args: string[]) {
    const result = await invoke(...args);
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  }

  const check = await help("--help");
  // 默认签名的提示不能靠 match 或 check-media 的子命令摘要补齐。
  assert.match(check.split("子命令：")[0], /离线检查.*不读附件.*不发送/);
  assert.match(await help("check-media", "--help"), /读取.*附件.*不发送/);
  const run = await help("run", "--help=cli");
  assert.doesNotMatch(run, /不发送/);
  assert.match(run, /发送.*可能计费/);
  assert.match(run, /重试前.*核对.*记录/);
  assert.match(run, /jr review judge run examples\/single\.yaml/);
});

test("消费项目挂载命令树，查询与动作一致，组合经 $input 读取签收原文", async t => {
  await offline(t);
  const review = join(root, "examples/review/jr.yaml");
  const { invoke, query } = await commands(review, "review", "judge");
  const help = await invoke("models", "--help=cli");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /jr review judge models/);
  assert.equal((await query(join(root, "examples/single.yaml"))).mode, "check");
  const { registry } = await loadActions(review);
  const tasks = expand({ tasks: [
    { id: "model", run: { "$system-one.models": { model } } },
    { id: "schema", run: { "$system-one.schema": { kind: "choice" } } },
    { id: "sample", run: { "$system-one.examples": { kind: "locate" } } },
    { id: "delivery", run: { $delivery: "包裹已送达。" } },
  ] }, registry);
  const [details, schema, sample, delivery] = await createRuntime(registry).run(tasks, "review");
  assert.deepEqual(details.result, await query("models", model));
  assert.deepEqual(schema.result, await query("schema", "choice"));
  assert.deepEqual(sample.result, { ...await query("examples", "locate"), via: { $send: {} } });
  assert.partialDeepStrictEqual(delivery.result, { mode: "check", model, questions: ["arrived", "evidence"] });
});

test("JR 预检不求值；只读槽只能提供非空白文字，检查不读取显式附件或调用发送动作", async t => {
  await offline(t);
  const { registry } = await loadActions(consumer);
  const read = t.mock.fn((value: Json) => value);
  const send = t.mock.fn(() => ({ answers }));
  registry.set("read", { version: "local", readOnly: true, plugin: { default: read } });
  registry.set("send", { version: "local", plugin: { default: send } });
  const tasks = (input: unknown) => expand({
    run: { "$system-one.check": { ...examples.boolean, via: { $send: {} }, input } },
  }, registry);
  const request = tasks([{ $read: "签收。" }, { file: "missing.png" }]);
  preflight(request, registry);
  assert.equal(read.mock.callCount(), 0);
  assert.throws(() => preflight(tasks({ $missing: {} }), registry), /未绑定/);
  const runtime = createRuntime(registry);
  await assert.rejects(runtime.run(tasks({ "$system-one": { ...examples.boolean, via } }), "nested"), /只读/);
  await assert.rejects(runtime.run(tasks([{ $read: { file: "x.png" } }]), "file"), /文字/);
  await assert.rejects(runtime.run(tasks({ $read: "  " }), "empty"), /input/);
  const [checked] = await runtime.run(request, "check");
  assert.partialDeepStrictEqual(checked.result, { mode: "check", via: "$send", media: ["image/png"] });
  assert.equal(send.mock.callCount(), 0);
});

test("换 JR 发送动作不改编码；保留槽位、原文与附件顺序，不外发路径或认证", async t => {
  const { dir } = await offline(t);
  await writeFile(join(dir, "local.png"), "\x89PNG\r\n\x1a\n", "latin1");
  const { registry } = await loadActions(consumer);
  const read = (id: Json) => id === 1 ? "订单" : id === 2 ? "  签收。\n" : null;
  registry.set("read", { version: "local", readOnly: true, plugin: { default: read } });
  function channel(name: string) {
    const calls: Json[] = [];
    const send = (wire: Json) => {
      calls.push(wire);
      return { answers };
    };
    registry.set(name, { version: "local", plugin: { default: send } });
    return calls;
  }
  const first = channel("a");
  const second = channel("b");
  const input = [{ $read: 1 }, "原文", { file: "local.png" }, { $read: 2 }];
  const data = { ...singleExample({ kind: "boolean" }), input, details: true };
  const attemptId = randomUUID();
  const variants = { left: { via: { $a: {} } }, right: { via: { $b: {} }, attemptId } };
  const tasks = expand({ run: { "$system-one": data }, variants }, registry);
  const rows = await createRuntime(registry).run(tasks, "dual");
  assert.equal(first.length, 1);
  assert.deepEqual(first, second);
  assert.doesNotMatch(JSON.stringify(first[0]), /account|authorization|local\.png/i);
  assert.ok(object(first[0]) && object(first[0].body));
  const parts = first[0].body.stateParts;
  assert.ok(Array.isArray(parts) && parts.length === input.length);
  assert.partialDeepStrictEqual(first[0], {
    provider: "vercel", path: "v4/ai/decision-model", headers: { "ai-model-id": model },
    body: {
      questions: { arrived: { type: "boolean" } },
      stateParts: [{ text: "订单" }, { text: "原文" }, { mediaType: "image/png" }, { text: "  签收。\n" }],
    },
  });
  assert.partialDeepStrictEqual(rows[0].result, { via: "$a", answers });
  assert.partialDeepStrictEqual(rows[1].result, { via: "$b", answers, attemptId });
});

test("JR 通道拒绝与回调返回缺少 answers 均原路失败，不重试或切换通道", async t => {
  await offline(t);
  const { registry } = await loadActions(consumer);
  const send = t.mock.fn(() => ({ unexpected: true }));
  send.mock.mockImplementationOnce(() => { throw new Error("通道拒绝"); });
  registry.set("send", { version: "local", plugin: { default: send } });
  const data = { ...examples.estimate, via: { $send: {} } };
  const tasks = expand({ run: { "$system-one": data } }, registry);
  const runtime = createRuntime(registry);
  await assert.rejects(runtime.run(tasks, "failed"), /通道拒绝/);
  await assert.rejects(runtime.run(tasks, "invalid"), /回调返回.*answers/);
  assert.equal(send.mock.callCount(), 2);
});

test("match 从单次文件和 JR 只读动作复用预检的逐题计划，不读附件、不开放发送槽", async t => {
  const { dir } = await offline(t);
  const { query, invoke } = await commands(manifest, "system-one");
  const request = {
    ...singleExample({ kind: "boolean" }), input: [{ file: "absent.mp4" }], details: true, attemptId: randomUUID(),
    questions: { hit: { locate: "签收", ranges: { start: [0, 2], end: [2, 4] } } },
  };
  const file = join(dir, "match.json");
  await writeFile(file, JSON.stringify(request));
  const validate = new Ajv({ strict: true }).compile(await query("schema", "match"));
  assert.ok(validate(request));
  assert.ok(!validate({ ...request, via }));
  const result = await query("match", file);
  const checked = await query(file);
  assert.partialDeepStrictEqual(result, { matches: [{
    model, current: true, native: false, conversions: { hit: { method: "choice" } }, questionPlan: checked.questionPlan,
  }] });
  const { registry } = await loadActions(consumer);
  const project = (extra: Record<string, Json>) =>
    expand({ run: { "$system-one.match": { ...request, ...extra } } }, registry);
  const tasks = project({ filter: { native: false } });
  const [row] = await createRuntime(registry).run(tasks, "match");
  assert.deepEqual(row.result, result);
  const invalid: Record<string, Json>[] = [
    { via }, { attemptId: "label" }, { filter: { context: 0 } }, { filter: { native: "false" } }, { filters: {} },
  ];
  for (const extra of invalid) {
    assert.throws(() => preflight(project(extra), registry), /via|attemptId|context|native|filters/);
  }
  await writeFile(file, JSON.stringify({ ...request, filter: { format: "unknown" } }));
  assert.match((await invoke("match", file)).stderr, /filter.format/);
});

test("筛选拼写错误先于刷新报错；有效的空交集返回空列表", async t => {
  await offline(t);
  const { query, invoke } = await commands(manifest, "system-one");
  const result = await invoke("models", "--question", "mutliChoice", "--refresh");
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /question.*multiChoice/);
  const empty = await query("models", "--input", "audio", "--question", "locate", "--native");
  assert.deepEqual(empty.models, []);
});

test("JR 与单次命令原样转交通道自己的别名，协议仍由 format 决定", async t => {
  const response = { answers: { arrived: { type: "noul", noul: 1 } } };
  const { dir, requests } = await defaultChannel(t, response);
  const { query, invoke } = await commands(manifest, "system-one");
  const request = {
    ...singleExample({ kind: "boolean" }), format: "openrouter", model: "nace-ai/drex-max-v2",
    provider: "custom", account: "demo", details: true,
  };
  const { registry } = await loadActions(consumer);
  const send = t.mock.fn((_wire: Json) => response);
  registry.set("direct", { version: "local", plugin: { default: send } });
  const tasks = expand({ run: { "$system-one": { ...request, via: { $direct: {} } } } }, registry);
  const [row] = await createRuntime(registry).run(tasks, "explicit");
  assert.partialDeepStrictEqual(row.result, { provider: "custom", format: "openrouter", via: "$direct", answers });
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(await requests(), []);
  const file = join(dir, "custom.json");
  const attemptId = randomUUID();
  await writeFile(file, JSON.stringify({ ...request, attemptId }));
  const validate = new Ajv().compile(await query("schema"));
  assert.ok(validate(request));
  assert.partialDeepStrictEqual(await query("run", file), { via: "$send", answers, attemptId });
  const wires = await requests();
  assert.deepEqual(wires, [send.mock.calls[0].arguments[0]]);
  assert.partialDeepStrictEqual(wires[0], {
    provider: "custom", account: "demo", path: "api/v1/decisions", headers: {}, body: { model: request.model },
  });
  const invalid = { ...request, account: "not an alias" };
  assert.equal(validate(invalid), false);
  await writeFile(file, JSON.stringify(invalid));
  const rejected = await invoke("run", file);
  assert.equal(rejected.exitCode, 1);
  assert.match(rejected.stderr, /account/);
  assert.deepEqual(await requests(), wires);
});
