import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { bindSettingsCallback as bindExplicit, type CallSettingsAction } from "@just-run/settings/explicit";
import { bindSettingsCallback, createProviderReader, createSettings } from "../../plugins/settings/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const selection = { plugin: "@demo/worker", field: "via", from: "route" };
const allow = [{ plugin: selection.plugin, profile: "default", field: "via" }];
const marker = "PRIVATE_MARKER";
const providerFile = "home/.config/jr/settings/.providers.yaml";

function safe(expected: string | RegExp) {
  return (error: unknown) => {
    assert(error instanceof Error);
    assert(!error.stack?.includes(marker));
    assert.equal(error.cause, undefined);
    if (typeof expected === "string") assert.equal(Reflect.get(error, "code"), expected, error.message);
    else assert.match(error.message, expected);
    return true;
  };
}

async function fixture(t: TestContext, target = "send") {
  const lab = await projectWorkspace(t);
  const context = { home: lab.home, jrHome: lab.file("global"), env: {} };
  const write = (use: string, options: object, permissions: unknown[] = allow) =>
    lab.put(providerFile, { providers: { route: { use, with: options, allow: permissions } } });
  await write("action", { action: target });
  return { ...lab, context, write, bind: () => bindSettingsCallback(selection, context) };
}

test("装配精确检查插件、profile 和字段；普通提供方与动作绑定不可混用", async t => {
  const lab = await fixture(t, "messenger.send");
  assert.equal(lab.bind().name, "messenger.send");
  for (const wrong of [{ plugin: "other" }, { field: "refresh" }, { profile: "work" }]) {
    assert.throws(() => bindSettingsCallback({ ...selection, ...wrong }, lab.context), safe(/未授权/));
  }
  assert.throws(() => bindSettingsCallback({ ...selection, from: marker }, lab.context), safe(/没有所选绑定/));
  let calls = 0;
  await assert.rejects(createProviderReader({ ...lab.context, providers: { action: () => { calls++; } } })(selection), safe(/不能作为取值/));
  assert.equal(calls, 0);
  await lab.write("action", { action: "messenger.send" }, [{ ...allow[0], profile: "work" }]);
  assert.equal(bindSettingsCallback({ ...selection, profile: "work" }, lab.context).name, "messenger.send");
  assert.throws(lab.bind, safe(/未授权/));
  await lab.write("env", { name: "TEST" });
  assert.throws(lab.bind, safe(/use: action/));
  await lab.write("action", { action: "$" + marker });
  assert.throws(lab.bind, safe(/动作名无效/));
  await lab.write("action", { action: "send", extra: marker });
  assert.throws(lab.bind, safe(/只能包含 action/));
  await lab.write("action", { action: "send" }, [...allow, { plugin: marker }]);
  assert.throws(lab.bind, safe(/绑定格式无效/));
  await lab.put(providerFile, marker + ": [");
  assert.throws(lab.bind, safe(/语法无效/));
});

test("调用方 Schema、非 JSON 实参与全局项目配置错误可区分", async t => {
  const lab = await fixture(t);
  const context = { ...lab.context, jrHome: lab.file(marker) };
  const callback = bindSettingsCallback(selection, context);
  await assert.rejects(callback.call({ [marker]: undefined }), safe("caller-input"));
  const invalid = bindSettingsCallback(selection, { ...context, resultSchema: { type: marker } });
  await assert.rejects(invalid.call(1), safe("caller-schema"));
  await assert.rejects(callback.call(1), safe("configuration"));
  const external = bindSettingsCallback(selection, context, async () => ({ ok: true, value: NaN }));
  await assert.rejects(external.call(1), safe("target-result"));
});

test("显式回调先检查消费方和调用契约，再交出 JSON 副本、目标和取消信号", async t => {
  const { context } = await fixture(t);
  const options = { ...context, schema: { type: "object" }, resultSchema: { type: "object" } };
  assert.throws(() => bindExplicit({ ...selection, field: "other" }, options), safe(/未授权/));
  const missing = bindExplicit(selection, options);
  await assert.rejects(missing.call(1), safe("caller-input"));
  await assert.rejects(missing.call({}), { code: "configuration", message: /CallSettingsAction/ });

  const input = { message: { text: "hello" } };
  const output = { receipt: { accepted: true } };
  const signal = new AbortController().signal;
  const calls: Parameters<CallSettingsAction>[] = [];
  const callback = bindExplicit(selection, options, async (...args) => {
    calls.push(args);
    return { ok: true, value: output };
  });
  await assert.rejects(callback.call(input, AbortSignal.abort(marker)), safe("aborted"));
  assert.equal(calls.length, 0);
  const result = await callback.call(input, signal);
  input.message.text = "changed";
  output.receipt.accepted = false;
  assert.deepEqual(calls, [["send", { message: { text: "hello" } }, context.jrHome, signal]]);
  assert.equal(calls[0][3], signal);
  assert.deepEqual(result, { receipt: { accepted: true } });
  const rejected = bindExplicit(selection, options, async () => ({ ok: false, code: "target-input" }));
  await assert.rejects(rejected.call(input), safe("target-input"));
  const invalid = bindExplicit(selection, options, async () => ({ ok: true, value: 1 }));
  await assert.rejects(invalid.call(input), safe("caller-result"));
});

test("显式执行端的无效回执不能冒充成功或取消，抛错与回执无效可区分", async t => {
  const { context } = await fixture(t);
  // 普通 JS 执行端不受 CallSettingsAction 的返回类型约束。
  const invalid: unknown[] = [
    { ok: "false", value: marker },
    { ok: 0, code: "target-input" },
    { ok: false, code: "aborted" },
    { ok: false, code: marker },
  ];
  for (const reply of invalid) {
    const callback = bindExplicit(selection, context, (async () => reply) as CallSettingsAction);
    await assert.rejects(callback.call(null), safe("target-result"));
  }
  const failed = bindExplicit(selection, context, async () => { throw Error(marker); });
  await assert.rejects(failed.call(null), safe("target-failed"));
});

test("显式回调已取消时不再读取迟到回执的内容", async t => {
  const { context } = await fixture(t);
  const controller = new AbortController();
  let reads = 0;
  const callback = bindExplicit(selection, context, async () => {
    controller.abort(marker);
    return {
      get ok(): true { reads++; return true; },
      get value() { reads++; return marker; },
    };
  });
  await assert.rejects(callback.call(null, controller.signal), safe("aborted"));
  assert.equal(reads, 0);
});

test("环境中的 JR_HOME 为空时回调使用用户目录下的全局项目", async t => {
  const lab = await fixture(t);
  await lab.put("home/.jr/jr.yaml", "exports: {actions: {send: ./send.mjs}}");
  await lab.put("home/.jr/send.mjs", "export default () => 42;");
  const callback = bindSettingsCallback(selection, { home: lab.home, env: { JR_HOME: "" } });
  assert.equal(await callback.call(null), 42);
});

test("目标返回 Schema 无法编译属于配置错误", async t => {
  const lab = await fixture(t);
  await lab.put("global/jr.yaml", `exports:
  actions:
    send:
      module: ./send.mjs
      resultSchema: {type: ${marker}}
`);
  await lab.put("global/send.mjs", "export default () => null;");
  await assert.rejects(lab.bind().call(null), safe("configuration"));
});

test("管理与装配不求值；实际调用按全局项目执行并分别校验两侧契约", async t => {
  const lab = await fixture(t, "messenger.send$now");
  await lab.put("global/jr.yaml", "plugins: {messenger: ../messenger/jr.yaml}\n");
  await lab.put("messenger/jr.yaml", `name: messenger
version: 1.0.0
exports:
  actions:
    send$now:
      module: ./send.mjs
      schema: {type: integer, minimum: 2}
      resultSchema: {type: integer, maximum: 10}
`);
  const loaded = lab.file("loaded");
  const invoked = lab.file("invoked");
  await lab.put("messenger/send.mjs", `import { appendFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(loaded)}, '');
export default async (value, ctx) => {
  appendFileSync(${JSON.stringify(invoked)}, 'x');
  if (value === 5) {
    await ctx.save(${JSON.stringify(marker)});
    throw Error(${JSON.stringify(marker)});
  }
  if (value === 4) throw Object.assign(Error(${JSON.stringify(marker)}), { code: "configuration", status: "unconfirmed" });
  if (value === 7) return { [${JSON.stringify(marker)}]: undefined };
  return value * 2;
};`);

  const settings = createSettings({ id: selection.plugin, fields: { via: { type: "string" } } }, { ...lab.context, cwd: lab.path });
  await settings.set("user", "via", selection.from);
  assert.deepEqual(await settings.check(), { ok: true });
  assert.deepEqual((await settings.resolve("via")).values, { via: selection.from });
  const callback = bindSettingsCallback(selection, { ...lab.context,
    schema: { type: "integer", maximum: 5 }, resultSchema: { type: "integer", minimum: 6 },
  });
  assert(!existsSync(loaded));
  await assert.rejects(callback.call(3, AbortSignal.abort(new Error(marker))), safe("aborted"));
  assert(!existsSync(loaded));
  await assert.rejects(callback.call(6), safe("caller-input"));
  assert(!existsSync(loaded));
  await assert.rejects(callback.call(1), safe("target-input"));
  assert(!existsSync(invoked));
  assert.equal(await callback.call(3), 6);
  assert.equal(readFileSync(invoked, "utf8"), "x");
  await assert.rejects(callback.call(2), safe("caller-result"));
  await assert.rejects(lab.bind().call(6), safe("target-result"));
  await assert.rejects(lab.bind().call(7), safe("target-result"));
  await assert.rejects(callback.call(4), safe("target-failed"));
  await assert.rejects(callback.call(5), safe("unconfirmed"));
});

test("额外实参不能装配或执行其他全局动作；槽位外的美元键仍是数据", async t => {
  const lab = await fixture(t);
  await lab.put("global/jr.yaml", `exports:
  actions:
    send:
      module: ./send.mjs
      slots: [/body]
      callbacks: {/receive: {}}
    other:
      module: ./other.mjs
      readOnly: true
`);
  const invoked = lab.file("send-invoked");
  const loadedOther = lab.file("other-loaded");
  await lab.put("global/send.mjs", `import { writeFileSync } from 'node:fs';
export default (input, ctx) => {
  writeFileSync(${JSON.stringify(invoked)}, '');
  return input.receive ? ctx.call(input.receive, null) : ctx.get(input.body ?? input.data);
};`);
  await lab.put("global/other.mjs", `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(loadedOther)}, '');
export default () => 7;`);
  const callback = lab.bind();
  for (const input of [
    { body: { $other: {} } },
    { receive: { $other: {} } },
    { body: { $other: {}, [marker]: true } },
  ]) await assert.rejects(callback.call(input), safe("nested-input"));
  assert(!existsSync(loadedOther));
  assert(!existsSync(invoked));
  const data = { $other: {} };
  assert.deepEqual(await callback.call({ data }), data);
  assert(!existsSync(loadedOther));
});

test("运行中取消会通知动作并结束等待，即使动作暂不退出", { timeout: 5_000 }, async t => {
  const lab = await fixture(t);
  await lab.put("global/jr.yaml", "exports: {actions: {send: ./send.mjs}}\n");
  const file = await lab.put("global/send.mjs", "export const target = {}; export default (_, { signal }) => target.send(signal);");
  const { target } = await import(pathToFileURL(file).href);
  const started = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  target.send = async (signal: AbortSignal) => {
    started.resolve(signal);
    try {
      await release.promise;
      return marker;
    } finally {
      finished.resolve();
    }
  };
  const controller = new AbortController();
  controller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
  const result = lab.bind().call(null, controller.signal);
  try {
    const signal = await Promise.race([started.promise, result.then(() => assert.fail("动作尚未进入便交付结果"))]);
    controller.abort(marker);
    await assert.rejects(result, error => {
      assert(error instanceof Error);
      assert.equal(error.name, "AbortError");
      return safe("aborted")(error);
    });
    assert.equal(signal.aborted, true);
    assert.notEqual(signal.reason, marker);
  } finally {
    release.resolve();
    if (controller.signal.aborted) await finished.promise;
  }
});
