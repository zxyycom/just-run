import assert from "node:assert/strict";
import { readFile, realpath, rename } from "node:fs/promises";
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
  const view = await waitForReceipt(host, id);
  assert.equal(view.status, "done");
  const [item] = view.items;
  assert("result" in item);
  assert.deepEqual(item.result, expected);
}

const observe = (host: Host, sequence: number, value: number) =>
  host.manage("observe", { source: "balance", object: "account", sequence, value });

test("预览核对默认入口和规则授权；源码变更后旧修订不能接入，拒绝前不求值", async t => {
  const { put, open, calls } = await account(t);
  const host = await open();
  const invalid = { ...rules.low, request: { run: { $cleanup: {} } } };
  await put("ungranted.yaml", { ...definition, exports: { ...definition.exports, triggers: { low: invalid } } });
  await assert.rejects(preview(host, { manifest: "./ungranted.yaml" }), /triggers\.low.*\$cleanup/);
  const stale = await preview(host, dev);
  assert.equal(stale.entry, "monitor");
  assert.deepEqual(stale.actions, ["inspect", "notify"]);
  assert.partialDeepStrictEqual(stale.rules, [{ name: "low", objects: ["account"] }]);
  assert.equal(await calls(), "");
  await put("probe.mjs", probe("stale"));
  await assert.rejects(host.manage("attach", { ...dev, revision: stale.revision }), /修订/);
  assert.equal(await calls(), "");
});

test("接入目标只接受一种路径字段；旧授权重启后沿用同一修订，不扩大授权", async t => {
  const { file, put, open, close, calls } = await account(t);
  let host = await open();
  const legacy = { project: "./jr.yaml", entry: "manual", dev: true };
  const current = { ...dev, entry: "manual" };
  const manifest = await realpath(file("jr.yaml"));
  const plan = await host.manage("preview-attach", legacy);
  assert("preview" in plan && object(plan.preview) && typeof plan.preview.revision === "string");
  const { revision } = plan.preview;
  assert.equal(plan.preview.manifest, manifest);
  assert(!("project" in plan.preview));
  const both = { ...legacy, ...current };
  await assert.rejects(preview(host, both), /manifest.*project/);
  await assert.rejects(host.manage("attach", { ...both, revision }), /manifest.*project/);
  await assert.rejects(host.manage("attach", { ...dev, revision }), /修订/);
  assert.equal(await calls(), "");
  const approved = await host.manage("attach", { ...legacy, revision });
  assert("preview" in approved && object(approved.preview) && !("project" in approved.preview));
  assert.equal(approved.preview.manifest, manifest);
  await close();
  const stored: unknown = JSON.parse(await readFile(file("jobs.json.grants/" + revision + ".json"), "utf8"));
  assert(object(stored));
  assert.deepEqual(stored.target, { name: "account", project: manifest, entry: "manual", dev: true });
  host = await open();
  assert.equal((await preview(host, current)).revision, revision);
  await put("other.yaml", definition);
  await assert.rejects(preview(host, { ...legacy, project: "other.yaml" }), /接入名称/);
  await assert.rejects(host.submit("denied", { run: { $notify: {} } }), /未绑定/);
  await assert.rejects(observe(host, 1, 18), /未启用/);
});

test("源码清单的具名绑定改写为 release 后沿用历史开发授权，重启后仍可重载实现", async t => {
  const { file, put, open, close } = await account(t);
  const target = { ...dev, entry: "manual" };
  const options = { source: "team", version: "^1.0.0", dev: true };
  const original = { ...definition, plugins: { agent: { project: "worker", ...options }, helper: "^1.0.0" } };
  await put("jr.yaml", original);
  const revision = await attach(await open(), target);
  await close();

  // 从旧格式独立核对 scope，不能只比较同一版本程序产生的两次预览。
  const stored: unknown = JSON.parse(await readFile(file("jobs.json.grants/" + revision + ".json"), "utf8"));
  assert(object(stored));
  const manifest = await realpath(file("jr.yaml"));
  const selected = { name: "account", project: manifest, entry: "manual", dev: true };
  const declarations = [[manifest, "account", "1.0.0", "inspect", "./probe.mjs", { version: "1.0.0" }]];
  const access = [{ watch: [await realpath(file("probe.mjs"))], fixed: {}, links: {}, declarations }];
  assert.equal(stored.scope, digest([selected, manifest, original, manifest, undefined, access]));

  const host = await open();
  await put("jr.yaml", { ...original, plugins: { ...original.plugins, agent: { release: "worker", ...options } } });
  assert.equal((await preview(host, target)).revision, revision);
  await put("probe.mjs", probe("reloaded"));
  await until(async () => {
    const info = await host.manage("inspect", {});
    assert("attachments" in info);
    assert.ifError(info.attachments[0].error);
    return info.attachments[0].revision !== revision;
  });
  await host.submit("updated", inspect);
  await result(host, "updated", "reloaded");
});

test("具名绑定只兼容发行名的键，别名、来源、版本、dev 和普通数据仍参与接入核验", async t => {
  const { put, open, calls } = await account(t);
  const host = await open();
  const agent = { release: "worker", source: "team", version: "^1.0.0", dev: true };
  const local = { module: "./probe.mjs", example: { project: "worker" } };
  const doc = { ...definition, plugins: { agent, local }, example: { plugins: { agent: { project: "worker" } } } };
  await put("jr.yaml", doc);
  const normal = await preview(host, { manifest: dev.manifest });
  await assert.rejects(host.manage("attach", { ...dev, revision: normal.revision }), /接入修订已变/);
  const { revision } = await preview(host, dev);
  const confirm = () => host.manage("attach", { ...dev, revision });
  for (const change of [{ release: "other" }, { source: "other" }, { version: "^2.0.0" }, { dev: false }]) {
    await put("jr.yaml", { ...doc, plugins: { agent: { ...agent, ...change }, local } });
    await assert.rejects(confirm(), /接入修订已变/);
  }
  await put("jr.yaml", { ...doc, plugins: { renamed: agent, local } });
  await assert.rejects(confirm(), /接入修订已变/);
  await put("jr.yaml", { ...doc, plugins: { agent, local: { ...local, example: { release: "worker" } } } });
  await assert.rejects(confirm(), /接入修订已变/);
  await put("jr.yaml", { ...doc, example: { plugins: { agent: { release: "worker" } } } });
  await assert.rejects(confirm(), /接入修订已变/);
  await put("jr.yaml", { ...doc, plugins: { agent: { ...agent, project: "worker" }, local } });
  await assert.rejects(confirm(), /release.*project/);
  assert.equal(await calls(), "");
});

test("手动入口不授权规则；改用开发接入后只自动重载实现，新增授权须重新确认", async t => {
  const { put, open, calls } = await account(t);
  const host = await open();
  await attach(host, { manifest: "./jr.yaml", entry: "manual" });
  await assert.rejects(host.submit("hidden", { run: { $cleanup: {} } }), /未绑定/);
  await assert.rejects(observe(host, 1, 18), /未启用/);
  await host.submit("A", inspect);
  await result(host, "A", "A");
  const initial = await attach(host, dev);
  const before = await calls();
  await attach(host, dev);
  assert.equal(await calls(), before, "重复接入不能重新执行模块");
  await put("probe.mjs", probe("B"));
  await until(async () => {
    const info = await host.manage("inspect", {});
    return "attachments" in info && info.attachments[0].revision !== initial;
  });
  await host.submit("B", inspect);
  await result(host, "B", "B");
  await result(host, "A", "A");
  await put("jr.yaml", { ...definition, exports: { ...definition.exports, services: {
    ...definition.exports.services, monitor: { actions: ["inspect", "notify", "cleanup"], triggers: ["low"] },
  } } });
  await until(async () => {
    const info = await host.manage("inspect", {});
    return "attachments" in info && Boolean(info.attachments[0].error);
  });
  assert.doesNotMatch(await calls(), /forbidden/, "未授权动作不能先求值再回滚");
  await assert.rejects(host.submit("bypass", { run: { $cleanup: {} } }), /未绑定/);
  await host.submit("again", inspect);
  await result(host, "again", "B");
});

test("切换实现并重启不重复提醒；日志轮转后沿用轮次，不写业务值", async t => {
  const { file, put, open, close, calls } = await account(t);
  let host = await open();
  const input = { manifest: "./jr.yaml" };
  await attach(host, input);
  async function notification(sequence: number, amount: number) {
    const state = await observe(host, sequence, amount);
    assert("triggers" in state && state.triggers[0].lastId);
    const id = state.triggers[0].lastId;
    await result(host, id, { amount, note: "private-sample" });
    // 日志异步追加；轮转后新文件也可能尚未创建。
    await until(async () => {
      try {
        return (await readFile(file("access.log"), "utf8")).includes(id);
      } catch (error) {
        if (object(error) && error.code === "ENOENT") return false;
        throw error;
      }
    });
    return id;
  }
  async function checkLog(path: string, id: string, round: number) {
    const text = await readFile(file(path), "utf8");
    assert.doesNotMatch(text, /private-sample|"(?:amount|value)"\s*:/);
    const records = text.trim().split("\n").flatMap(line => {
      const row: unknown = JSON.parse(line);
      assert(object(row));
      return row.kind === "trigger-submit" ? [[row.id, row.name, row.round]] : [];
    });
    assert.deepEqual(records, [[id, "low", round]]);
  }
  const first = await notification(1, 19);
  await observe(host, 2, 18);
  assert.equal((await host.list(0, 10)).total, 1);
  await put("probe.mjs", probe("B"));
  await attach(host, input);
  await close();
  await rename(file("access.log"), file("previous.log"));
  await checkLog("previous.log", first, 1);
  host = await open();
  await observe(host, 3, 12);
  await observe(host, 4, 30);
  const second = await notification(5, 17);
  assert.notEqual(second, first);
  await close();
  await checkLog("access.log", second, 2);
  assert.deepEqual((await calls()).match(/notify:\d+/g), ["notify:19", "notify:17"]);
});

test("同名接入冲突；退出只撤销自身动作和规则，旧结果可查但不能重跑", async t => {
  const { put, open } = await account(t);
  let host = await open();
  await attach(host, dev);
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
