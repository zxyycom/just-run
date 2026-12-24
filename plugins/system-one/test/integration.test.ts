import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Ajv } from "ajv";
import * as v from "valibot";
import { preflight } from "../../../src/bindings.ts";
import { object, type Json } from "../../../src/model.ts";
import { loadProject } from "../../../src/project.ts";
import { expand } from "../../../src/request.ts";
import { createRuntime } from "../../../src/runtime.ts";
import decide, { inspect } from "../src/action.ts";
import { examples, singleExample } from "../src/discovery.ts";
import { commands } from "./cli.ts";
import { checkFile, runFile } from "../file-command.ts";
import { gateway, offline } from "./offline.ts";

const root = join(import.meta.dirname, "..");
const manifest = join(root, "jr.yaml");
const consumer = join(root, "examples/review/jr.yaml");
const { model, via } = examples.boolean;
const answers = { arrived: { type: "boolean", probability: 1 } };

test("单次示例符合无 via 契约，默认检查不读附件或联网，仅 run <file> 发送一次", async t => {
  const data = [{ provider: "vercel", pin: "local", on: true }];
  const { dir, calls, posts } = await gateway(t, data, () => Response.json({ answers }));
  const { query, invoke } = await commands(manifest, "system-one");
  const validate = new Ajv().compile(await query("schema"));
  const sample = await query("examples", "boolean");
  assert.ok(validate(sample));
  assert.ok(!Object.hasOwn(sample, "via"));
  assert.ok(!validate({ ...sample, via }));
  assert.ok(!validate({ ...sample, onAttempt: { $offline: {} } }));
  const file = join(dir, "input.json");
  await writeFile(file, JSON.stringify({ ...sample, input: [{ file: "absent.png" }] }));
  const checked = await query(file);
  assert.ok(!Object.hasOwn(checked, "questionPlan"));
  assert.partialDeepStrictEqual(checked, {
    mode: "check", via: "$magpie.native", media: ["image/png"], upstreamQuestions: 1,
  });
  for (const args of [["run"], [file, "--run"], ["models", "--run"]]) {
    assert.equal((await invoke(...args)).exitCode, 2);
  }
  assert.deepEqual(calls, []);
  await writeFile(file, JSON.stringify(sample));
  const sent = await query("run", file);
  assert.ok(!Object.hasOwn(sent, "timing"));
  assert.partialDeepStrictEqual(sent, { model, via: "$magpie.native", answers });
  assert.equal(posts.length, 1);
  assert.partialDeepStrictEqual(posts[0], {
    path: "/v1/magpie/native/vercel/v4/ai/decision-model", account: "local", model,
  });
});

test("单次命令和公开契约按 Magpie 校验账户；自定义通道保留自己的别名", async t => {
  const { dir } = await offline(t);
  const { query, invoke } = await commands(manifest, "system-one");
  const sample = { ...singleExample({ kind: "boolean" }), account: "demo", strict: true };
  const validate = new Ajv().compile(await query("schema"));
  assert.equal(validate(sample), false);
  const file = join(dir, "alias.json");
  await writeFile(file, JSON.stringify(sample));
  for (const args of [[file], ["check-media", file], ["run", file]]) {
    const result = await invoke(...args);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /account.*jr-magpie accounts/);
    assert.doesNotMatch(result.stderr, /demo/);
  }
  const { registry } = await loadProject(consumer);
  const request = { ...sample, via: { $offline: {} } };
  const tasks = expand({ run: { "$system-one.check": request } }, registry);
  const [row] = await createRuntime(registry).run(tasks, "custom-alias");
  assert.partialDeepStrictEqual(row.result, { mode: "check", via: "$offline" });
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
  const data = [{ provider: "vercel", pin: "local", on: true }];
  const { dir, calls, posts } = await gateway(t, data, () => Response.json({ answers }));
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
  assert.ok(!JSON.stringify(checked).includes(sha256));
  const { registry } = await loadProject(consumer);
  const tasks = expand({ run: { "$system-one": { ...request, via } } }, registry);
  await writeFile(source, "%PDF-1.6");
  for (const mode of ["check-media", "run"]) {
    const result = await invoke(mode, file);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /input\[2\].*SHA-256 不符/);
    assert.doesNotMatch(result.stderr, /proof\.pdf|[a-f0-9]{64}/i);
  }
  await assert.rejects(createRuntime(registry).run(tasks, "changed-media"), /SHA-256 不符/);
  assert.deepEqual(calls, []);
  assert.equal(posts.length, 0);
  await writeFile(source, original);
  await query("run", file);
  assert.equal(posts.length, 1);
  assert.doesNotMatch(JSON.stringify(posts[0].body), /sha256|[a-f0-9]{64}/i);
});

test("附件检查与执行共用编码；仅显式发送，统计按 UTF-8 JSON 计量", async t => {
  const reply = { answers, model: "模拟响应" };
  const data = [{ provider: "vercel", pin: "local", on: true }];
  const { dir, calls, posts } = await gateway(t, data, () => Response.json(reply));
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
    attachmentBytes: 8, questionPlan: { arrived: { method: "native", upstreamQuestions: 1 } },
  });
  const { registry } = await loadProject(consumer);
  const task = expand({ run: { "$system-one.check-media": { ...request, via } } }, registry);
  const [row] = await createRuntime(registry).run(task, "media");
  assert.deepEqual(row.result, check);
  assert.deepEqual(calls, []);
  const sent = await query("run", file);
  assert.equal(posts.length, 1);
  assert.equal(check.requestBytes, Buffer.byteLength(JSON.stringify(posts[0].body)));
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
  const reply = await decide(request, async ({ body }) => {
    const shape = v.record(v.string(), v.object({ type: v.literal("boolean"), instructions: v.string() }));
    const entries = Object.entries(v.parse(shape, body.questions));
    assert.equal(entries.length, questionPlan.sign.upstreamQuestions);
    return { answers: Object.fromEntries(entries.map(([id, question]) => {
      assert.ok(question.instructions.includes(none));
      return [id, { type: "boolean", probability: 0.6 }];
    })) };
  });
  assert.partialDeepStrictEqual(reply.answers, { sign: { type: "locate", locations: [] } });
});

test("按调用目录读文件；标准输入按字节限长，拒绝重复键、非法 UTF-8 和多文档", async t => {
  const { dir } = await offline(t);
  const first = Buffer.from(JSON.stringify(singleExample({ kind: "boolean" })));
  function command(...chunks: Uint8Array[]) {
    const cli = { cwd: dir, async *stdin() { yield* chunks; } };
    return { cli, signal: new AbortController().signal };
  }
  await writeFile(join(dir, "request.json"), first);
  const expected = await checkFile({ file: "request.json" }, command());
  const padding = Buffer.alloc(1024 * 1024 - first.length, " ");
  assert.deepEqual(await checkFile({ file: "-" }, command(first, padding)), expected);
  await assert.rejects(runFile({ file: "-" }, command(first, padding, Buffer.from(" "))), /1 MiB/);
  const invalid = ["a: 1\na: 2", "a: 1\n---\nb: 2", "a: &label 1\nb: *label", "a: !!int 1", "1: value"];
  for (const bad of [...invalid.map(text => Buffer.from(text)), Buffer.of(255)]) {
    await assert.rejects(runFile({ file: "-" }, command(bad)), /UTF-8/);
  }
});

test("单次文件不能注入动作、通道、执行开关或 JR 批次", async t => {
  const { dir } = await offline(t);
  const { invoke } = await commands(manifest, "system-one");
  const file = join(dir, "invalid.json");
  const sample = singleExample({ kind: "boolean" });
  const invalid = [
    { via }, { onAttempt: { $offline: {} } }, { input: { "$magpie.status": {} } },
    { mode: "check-media" }, { mode: "run" }, { tasks: [] },
  ];
  for (const extra of invalid) {
    await writeFile(file, JSON.stringify({ ...sample, ...extra }));
    for (const args of [[file], ["run", file]]) {
      const result = await invoke(...args);
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /System One|via|global-jr preview/);
    }
  }
});

test("JR check 和 check-media 省略 via 时不返回通道；显式回调只校验绑定，不调用", async t => {
  const { dir } = await offline(t);
  await writeFile(join(dir, "note.pdf"), "%PDF-1.7");
  const { registry } = await loadProject(consumer);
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
  const { registry } = await loadProject(consumer);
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
  assert.throws(() => check({ via: { "$magpie.native": { key: "x" } } }), /via/);
  assert.throws(() => check({ via: { ...via, $offline: {} } }), /via/);
});

test("消费项目挂载命令树，查询与动作一致，组合经 $input 读取签收原文", async t => {
  await offline(t);
  const { invoke, query } = await commands(consumer, "review", "judge");
  const help = await invoke("models", "--help=cli");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /jr review judge models/);
  assert.equal((await query(join(root, "examples/single.yaml"))).mode, "check");
  const { registry } = await loadProject(consumer);
  const tasks = expand({ tasks: [
    { id: "model", run: { "$system-one.models": { model } } },
    { id: "schema", run: { "$system-one.schema": { kind: "choice" } } },
    { id: "sample", run: { "$system-one.examples": { kind: "locate" } } },
    { id: "delivery", run: { $delivery: "包裹已送达。" } },
  ] }, registry);
  const [details, schema, sample, delivery] = await createRuntime(registry).run(tasks, "review");
  assert.deepEqual(details.result, await query("models", model));
  assert.deepEqual(schema.result, await query("schema", "choice"));
  assert.deepEqual(sample.result, { ...await query("examples", "locate"), via });
  assert.partialDeepStrictEqual(delivery.result, { mode: "check", model, questions: ["arrived", "evidence"] });
});

test("JR 预检不求值；只读槽只能提供非空白文字，检查不读取显式附件或调用发送动作", async t => {
  await offline(t);
  const { registry } = await loadProject(consumer);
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
  await assert.rejects(runtime.run(tasks({ "$system-one": examples.boolean }), "nested"), /只读/);
  await assert.rejects(runtime.run(tasks([{ $read: { file: "x.png" } }]), "file"), /文字/);
  await assert.rejects(runtime.run(tasks({ $read: "  " }), "empty"), /input/);
  const [checked] = await runtime.run(request, "check");
  assert.partialDeepStrictEqual(checked.result, { mode: "check", via: "$send", media: ["image/png"] });
  assert.equal(send.mock.callCount(), 0);
});

test("换 JR 发送动作不改编码；保留槽位、原文与附件顺序，不外发路径或认证", async t => {
  const { dir } = await offline(t);
  await writeFile(join(dir, "local.png"), "\x89PNG\r\n\x1a\n", "latin1");
  const { registry } = await loadProject(consumer);
  registry.set("read", { version: "local", readOnly: true, plugin: { default: value => value } });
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
  const source = { $read: "  签收。\n" };
  const data = { ...singleExample({ kind: "boolean" }), input: ["原文", { file: "local.png" }, source] };
  const variants = { left: { via: { $a: {} } }, right: { via: { $b: {} } } };
  const tasks = expand({ run: { "$system-one": data }, variants }, registry);
  const rows = await createRuntime(registry).run(tasks, "dual");
  assert.equal(first.length, 1);
  assert.deepEqual(first, second);
  assert.doesNotMatch(JSON.stringify(first[0]), /magpie|account|authorization|local\.png/i);
  assert.partialDeepStrictEqual(first[0], {
    provider: "vercel", path: "v4/ai/decision-model", headers: { "ai-model-id": model },
    body: {
      questions: { arrived: { type: "boolean" } },
      stateParts: [{ text: "原文" }, { mediaType: "image/png" }, { text: source.$read }],
    },
  });
  assert.partialDeepStrictEqual(rows[0].result, { via: "$a", answers });
  assert.partialDeepStrictEqual(rows[1].result, { via: "$b", answers });
});

test("通道拒绝与回调返回缺少 answers 均原路失败，不重试或切回 Magpie", async t => {
  await offline(t);
  const { registry } = await loadProject(consumer);
  const send = t.mock.fn(() => ({ unexpected: true }));
  send.mock.mockImplementationOnce(() => { throw new Error("通道拒绝"); });
  registry.set("send", { version: "local", plugin: { default: send } });
  const data = { ...examples.estimate, via: { $send: {} } };
  const tasks = expand({ run: { "$system-one": data } }, registry);
  const runtime = createRuntime(registry);
  await assert.rejects(runtime.run(tasks, "failed"), /通道拒绝/);
  await assert.rejects(runtime.run(tasks, "invalid"), /answers|回调返回/);
  assert.equal(send.mock.callCount(), 2);
});

test("match 从单次文件和 JR 只读动作复用预检的逐题计划，不读附件、不开放发送槽", async t => {
  const { dir } = await offline(t);
  const { query, invoke } = await commands(manifest, "system-one");
  const request = {
    ...singleExample({ kind: "boolean" }), input: [{ file: "absent.mp4" }], details: true,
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
  const { registry } = await loadProject(consumer);
  const project = (extra: Record<string, Json>) =>
    expand({ run: { "$system-one.match": { ...request, ...extra } } }, registry);
  const tasks = project({ filter: { native: false } });
  const [row] = await createRuntime(registry).run(tasks, "match");
  assert.deepEqual(row.result, result);
  const invalid: Record<string, Json>[] = [{ via }, { filter: { context: 0 } }, { filter: { native: "false" } }, { filters: {} }];
  for (const extra of invalid) {
    assert.throws(() => preflight(project(extra), registry), /via|context|native|filters/);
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

test("models --refresh 预热实际供应商；JR 与单次命令复用别名，协议仍由 format 决定", async t => {
  const provider = "custom";
  const data = [{ provider, pin: "local", on: true }];
  const response = { answers: { arrived: { type: "noul", noul: 1 } } };
  const { dir, posts, calls } = await gateway(t, data, () => Response.json(response));
  const { query } = await commands(manifest, "system-one");
  const listed = await query("models", "--refresh", "--input", "video");
  assert.deepEqual(listed.magpie, { port: 3425, providers: [{ id: provider, enabled: 1 }] });
  assert.partialDeepStrictEqual(listed.models, [{ model }]);
  assert.deepEqual(listed.models, (await query("models", "--input", "video")).models);
  const project = await loadProject(consumer);
  const [aliases] = await createRuntime(project.registry).run(
    expand({ run: { "$magpie.accounts": { provider } } }, project.registry), "aliases",
  );
  const { accounts: [first] } = v.parse(v.object({
    accounts: v.array(v.object({ account: v.string() })),
  }), aliases.result);
  assert.ok(first.account);
  data.push({ provider, pin: "other", on: true });
  await query("models", "--refresh");
  assert.equal(posts.length, 0);
  calls.length = 0;
  const request = {
    ...singleExample({ kind: "boolean" }), format: "openrouter", model: "nace-ai/drex-max-v2", provider,
  };
  const { registry } = await loadProject(consumer);
  const runtime = createRuntime(registry);
  const run = (id: string, params: object) =>
    runtime.run(expand({ run: { "$system-one": { ...params, via } } }, registry), id);
  await assert.rejects(run("ambiguous", request), /唯一/);
  const selected = { ...request, account: first.account };
  assert.ok(new Ajv().compile(await query("schema"))(selected));
  const [row] = await run("selected", selected);
  assert.partialDeepStrictEqual(row.result, { provider, format: "openrouter", answers });
  const file = join(dir, "custom.json");
  await writeFile(file, JSON.stringify(selected));
  await query("run", file);
  assert.deepEqual(calls.filter(call => call === "3425 POST"), ["3425 POST", "3425 POST"]);
  assert.ok(calls.every(call => call === "3425 POST" || call === "3425 /api/hello"));
  assert.deepEqual(posts[0], posts[1]);
  assert.partialDeepStrictEqual(posts[0], {
    account: "local", path: "/v1/magpie/native/custom/api/v1/decisions", body: { model: request.model },
  });
});
