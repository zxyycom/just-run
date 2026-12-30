import assert from "node:assert/strict";
import { readFile, realpath } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { digest } from "../../plugins/contracts/json.ts";
import { object, type Json } from "../../plugins/contracts/model.ts";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";
import { attach, preview } from "./attachment.ts";

const rules = {
  low: { objects: ["account"], when: { source: "balance", below: 20, reset: 30 },
    request: { run: { $notify: { amount: "$trigger.value", note: "private-sample" } } } },
};
const definition = {
  name: "account", defaultService: "monitor", version: "1.0.0",
  exports: {
    services: { manual: { actions: ["inspect"] }, monitor: { actions: ["inspect", "notify"], triggers: ["low"] } },
    actions: { inspect: "./probe.mjs", notify: "./notify.mjs", cleanup: "./forbidden.mjs" }, triggers: rules,
  },
};
const log = 'import {appendFileSync} from "node:fs"; const record = x => appendFileSync(process.env.JR_HOME + "/calls", x);';
const probe = (label: string) => log + 'record("load");export default ()=>' + JSON.stringify(label);
const dev = { manifest: "./jr.yaml", dev: true };
const inspect = { run: { $inspect: {} } };

async function account(t: TestContext) {
  const { file, put, open, close } = await hostFixture(t);
  await put("host.json", { state: "jobs.json", log: "access.log", init: { plugins: {} } });
  await put("jr.yaml", definition);
  await put("home/calls", "");
  await put("probe.mjs", probe("A"));
  await put("notify.mjs", log + 'export default x=>{record("notify:"+x.amount);return x}');
  await put("forbidden.mjs", log + 'record("forbidden");export default () => "cleanup";');
  const calls = () => readFile(file("home/calls"), "utf8");
  return { file, put, open, close, calls };
}

async function until(ready: () => Promise<boolean>) {
  const end = performance.now() + 7000;
  while (!await ready()) {
    if (performance.now() > end) assert.fail("等待服务状态超时");
    await delay(30);
  }
}

async function result(host: Host, id: string, expected: Json) {
  assert.partialDeepStrictEqual(await waitForReceipt(host, id), { status: "done", items: [{ result: expected }] });
}

const observe = (host: Host, sequence: number, value: number) =>
  host.manage("observe", { source: "balance", object: "account", sequence, value });

test("预览核对默认入口和规则授权；源码变更后旧修订不能接入，拒绝前不求值", async t => {
  const { put, open, calls } = await account(t);
  const host = await open();
  const invalid = { ...rules.low, request: { run: { $cleanup: {} } } };
  await put("ungranted.yaml", { ...definition, exports: { ...definition.exports, triggers: { low: invalid } } });
  await assert.rejects(preview(host, { manifest: "./ungranted.yaml" }), /triggers\.low.*\$cleanup/);
  const stale = await preview(host, { manifest: dev.manifest });
  assert.equal(stale.entry, "monitor");
  assert.deepEqual(stale.actions, ["inspect", "notify"]);
  assert.partialDeepStrictEqual(stale.rules, [{ name: "low", objects: ["account"] }]);
  assert.equal(await calls(), "");
  await assert.rejects(host.manage("attach", { ...dev, revision: stale.revision }), /修订/, "不能追加开发授权");
  await put("probe.mjs", probe("stale"));
  await assert.rejects(host.manage("attach", { manifest: dev.manifest, revision: stale.revision }), /修订/);
  assert.equal(await calls(), "");
});

test("旧开发授权迁移字段后仍可重载源码；手动入口不能自动扩大权限", async t => {
  const { file, put, open, close, calls } = await account(t);
  const target = { ...dev, entry: "manual" };
  const options = { source: "team", version: "^1.0.0", dev: true };
  const original = { ...definition, plugins: { agent: { project: "worker", ...options }, helper: "^1.0.0" } };
  await put("jr.yaml", original);
  const host = await open();
  const legacy = { project: dev.manifest, entry: "manual", dev: true };
  await assert.rejects(preview(host, { ...legacy, ...target }), /manifest.*project/);
  const revision = await attach(host, legacy);
  await close();

  // 从旧格式独立核对 scope，不能只比较同一版本程序产生的两次预览。
  const stored: unknown = JSON.parse(await readFile(file("jobs.json.grants/" + revision + ".json"), "utf8"));
  assert(object(stored));
  const manifest = await realpath(file("jr.yaml"));
  const selected = { name: "account", project: manifest, entry: "manual", dev: true };
  const declarations = [[manifest, "account", "1.0.0", "inspect", "./probe.mjs", { version: "1.0.0" }]];
  const access = [{ watch: [await realpath(file("probe.mjs"))], fixed: {}, links: {}, declarations }];
  assert.equal(stored.scope, digest([selected, manifest, original, manifest, undefined, access]));
  assert.deepEqual(stored.target, selected);
  const current = { ...original, plugins: { ...original.plugins, agent: { release: "worker", ...options } } };
  await put("jr.yaml", current);
  const reopened = await open();
  assert.equal((await preview(reopened, target)).revision, revision);
  await assert.rejects(reopened.submit("denied", { run: { $notify: {} } }), /未绑定/);
  await assert.rejects(observe(reopened, 1, 18), /未启用/);
  await put("probe.mjs", probe("B"));
  await until(async () => {
    const info = await reopened.manage("inspect", {});
    assert("attachments" in info);
    assert.ifError(info.attachments[0].error);
    return info.attachments[0].revision !== revision;
  });
  await reopened.submit("updated", inspect);
  await result(reopened, "updated", "B");

  await put("jr.yaml", { ...current, exports: { ...current.exports, services: {
    ...current.exports.services, manual: { actions: ["inspect", "cleanup"] },
  } } });
  await until(async () => {
    const info = await reopened.manage("inspect", {});
    return "attachments" in info && Boolean(info.attachments[0].error);
  });
  assert.doesNotMatch(await calls(), /forbidden/, "未授权动作不能先求值再回滚");
  await assert.rejects(reopened.submit("bypass", { run: { $cleanup: {} } }), /未绑定/);
  await reopened.submit("again", inspect);
  await result(reopened, "again", "B");
});

test("接入换版与重启不重复提醒，诊断日志不写业务值", async t => {
  const { put, open, close, calls } = await account(t);
  const access = await put("access.log", "");
  let host = await open();
  const input = { manifest: "./jr.yaml" };
  await attach(host, input);
  async function notification(sequence: number, amount: number) {
    const state = await observe(host, sequence, amount);
    assert("triggers" in state && state.triggers[0].lastId);
    const id = state.triggers[0].lastId;
    await result(host, id, { amount, note: "private-sample" });
    return id;
  }
  const first = await notification(1, 19);
  await put("probe.mjs", probe("B"));
  await attach(host, input);
  host = await open();
  await observe(host, 2, 12);
  await observe(host, 3, 30);
  const second = await notification(4, 17);
  assert.notEqual(second, first);
  await close();
  assert.deepEqual((await calls()).match(/notify:\d+/g), ["notify:19", "notify:17"]);
  // 日志异步追加，两个批号都出现后才能核对内容。
  await until(async () => {
    const text = await readFile(access, "utf8");
    if (!text.includes(first) || !text.includes(second)) return false;
    assert.doesNotMatch(text, /private-sample|"(?:amount|value)"\s*:/);
    return true;
  });
});

test("同名接入冲突；退出只撤销自身动作和规则，旧结果可查但不能重跑", async t => {
  const { put, open } = await account(t);
  let host = await open();
  await attach(host, { manifest: dev.manifest });
  await host.submit("A", inspect);
  await result(host, "A", "A");
  await put("second/jr.yaml", { name: "other", defaultService: "manual",
    exports: { services: { manual: { actions: ["echo"] } }, actions: { echo: "./echo.mjs" } } });
  await put("second/echo.mjs", "export default value=>value");
  await attach(host, { manifest: "second/jr.yaml" });
  await assert.rejects(attach(host, { ...dev, name: "third" }), /冲突/);
  host = await open();
  await host.manage("detach", { name: "account" });
  await assert.rejects(observe(host, 6, 17), /未启用/);
  await assert.rejects(host.submit("removed", inspect), /未绑定/);
  await assert.rejects(host.control("A", "rerun"), { statusCode: 409 });
  await result(host, "A", "A");
  await host.submit("other", { run: { $echo: "ok" } });
  await result(host, "other", "ok");
});
