import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { bindSettingsCallback, createProviderReader, createSettings } from "@just-run/settings";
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

test("调用方 Schema 与实参错误、取消和全局项目配置错误可区分", async t => {
  const lab = await fixture(t);
  const context = { ...lab.context, jrHome: lab.file(marker) };
  const callback = bindSettingsCallback(selection, { ...context, schema: { type: "integer" } });
  await assert.rejects(callback.call(marker), safe("caller-input"));
  const invalid = bindSettingsCallback(selection, { ...context, resultSchema: { type: marker } });
  await assert.rejects(invalid.call(1), safe("caller-schema"));
  const controller = new AbortController();
  controller.abort(new Error(marker));
  await assert.rejects(callback.call(1, controller.signal), safe("aborted"));
  await assert.rejects(callback.call(1), safe("configuration"));
});

test("管理与装配不求值；实际调用按全局项目执行并分别校验两侧契约", async t => {
  const lab = await fixture(t, "messenger.send");
  await lab.put("global/jr.yaml", "plugins: {messenger: ../messenger/jr.yaml}\n");
  await lab.put("messenger/jr.yaml", `name: messenger
version: 1.0.0
exports:
  actions:
    send:
      module: ./send.mjs
      schema: {type: integer, minimum: 2}
      resultSchema: {type: integer, maximum: 10}
`);
  const invoked = lab.file("invoked");
  const loaded = lab.file("loaded");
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
  await assert.rejects(callback.call(6), safe("caller-input"));
  assert(!existsSync(loaded));
  await assert.rejects(callback.call(1), safe("target-input"));
  assert(!existsSync(invoked));
  assert.equal(await callback.call(3), 6);
  await assert.rejects(callback.call(2), safe("caller-result"));
  await assert.rejects(lab.bind().call(6), safe("target-result"));
  await assert.rejects(lab.bind().call(7), safe("target-result"));
  await assert.rejects(callback.call(4), safe("target-failed"));
  await assert.rejects(callback.call(5), safe("unconfirmed"));
  assert.equal(readFileSync(invoked, "utf8"), "xxxxxx");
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
  assert(existsSync(invoked));
});

test("运行中取消会通知动作并结束等待，即使动作暂不退出", { timeout: 5_000 }, async t => {
  const lab = await fixture(t);
  await lab.put("global/jr.yaml", "exports: {actions: {send: ./send.mjs}}\n");
  const key = Symbol.for(lab.path);
  const state = {
    started: Promise.withResolvers<void>(), stopped: Promise.withResolvers<unknown>(),
    release: Promise.withResolvers<void>(), finished: Promise.withResolvers<void>(),
  };
  const globals = globalThis as typeof globalThis & Record<symbol, typeof state>;
  globals[key] = state;
  lab.cleanup.defer(() => {
    state.release.resolve();
    delete globals[key];
  });
  await lab.put("global/send.mjs", `export default async (_, { signal }) => {
  const state = globalThis[Symbol.for(${JSON.stringify(lab.path)})];
  signal.addEventListener("abort", () => state.stopped.resolve(signal.reason), { once: true });
  state.started.resolve();
  try { await state.release.promise; return ${JSON.stringify(marker)}; }
  finally { state.finished.resolve(); }
};`);
  const controller = new AbortController();
  controller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
  const result = lab.bind().call(null, controller.signal);
  try {
    await Promise.race([state.started.promise, result.then(() => assert.fail("动作尚未进入便交付结果"))]);
    controller.abort(marker);
    await assert.rejects(result, error => {
      assert(error instanceof Error);
      assert.equal(error.name, "AbortError");
      return safe("aborted")(error);
    });
    assert.notEqual(await state.stopped.promise, marker);
  } finally {
    state.release.resolve();
    if (controller.signal.aborted) await state.finished.promise;
  }
});
