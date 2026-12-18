// 仅用隔离宿主、受信测试项目和本地计数器，验证接入确认、开发切换与撤销。
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import { object, type Json } from "../src/model.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-attach-"));
const file = (path: string) => join(dir.path, path);
process.env.JR_HOME = dir.path;
const rules = {
  low: { objects: ["account"], when: { source: "balance", below: 20, reset: 30 },
    request: { run: { $notify: { amount: "$trigger.value", note: "private-sample" } } } },
};
const project = {
  name: "account", defaultService: "monitor", version: "1.0.0",
  exports: {
    services: { manual: { actions: ["inspect"] }, monitor: { actions: ["inspect", "notify"], triggers: ["low"] } },
    actions: { inspect: "./probe.mjs", notify: "./notify.mjs", cleanup: "./forbidden.mjs" }, triggers: rules,
  },
};
const put = (name: string, data: unknown) => writeFile(file(name), typeof data === "string" ? data : JSON.stringify(data));
const log = 'import {appendFileSync} from "node:fs"; const record = x => appendFileSync(process.env.JR_HOME + "/calls", x);';
const probe = (label: string) => log + 'record("load");export default ()=>' + JSON.stringify(label);
await put("service.yaml", { state: "jobs.json", log: "access.log", init: { plugins: {} } });
await put("jr.yaml", project);
await put("calls", "");
await put("probe.mjs", probe("A"));
await put("notify.mjs", log + 'export default x=>{record("notify:"+x.amount);return x}');
await put("forbidden.mjs", log + 'record("forbidden");export default () => "cleanup";');
const config = file("service.yaml");
let host = await openHost(config);
const preview = async (input: Record<string, Json>) => {
  const result = await host.manage("preview-attach", input);
  assert("preview" in result && object(result.preview) && typeof result.preview.revision === "string");
  const { revision, entry, actions, rules } = result.preview;
  return { revision, entry, actions, rules };
};
async function attach(input: Record<string, Json>) {
  const { revision } = await preview(input);
  await host.manage("attach", { ...input, revision });
  return revision;
}
async function until(ready: () => Promise<boolean>) {
  const end = Date.now() + 7000;
  while (!await ready()) {
    if (Date.now() > end) assert.fail("等待服务状态超时");
    await delay(30);
  }
}
async function result(id: string, expected: Json) {
  await until(async () => (await host.query(id)).status === "done");
  const item = (await host.query(id)).items[0];
  assert("result" in item);
  assert.deepEqual(item.result, expected);
}
const dev = { project: "./jr.yaml", dev: true };
const inspect = { run: { $inspect: {} } };
const observe = (sequence: number, value: number) =>
  host.manage("observe", { source: "balance", object: "account", sequence, value });
async function notification(sequence: number, amount: number) {
  const state = await observe(sequence, amount);
  assert("triggers" in state && state.triggers[0].lastId);
  const id = state.triggers[0].lastId;
  await result(id, { amount, note: "private-sample" });
  // 日志异步追加；轮转前确认本轮关联记录已落盘。
  await until(async () => (await readFile(file("access.log"), "utf8")).includes(id));
  return id;
}
async function checkLog(path: string, id: string, round: number) {
  const text = await readFile(file(path), "utf8");
  assert.doesNotMatch(text, /private-sample|"(?:amount|value)"\s*:/);
  const records = text.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.kind === "trigger-submit");
  assert.deepEqual(records.map(row => [row.id, row.name, row.round]), [[id, "low", round]]);
}
try {
  const invalid = { ...rules.low, request: { run: { $cleanup: {} } } };
  await put("ungranted.yaml", { ...project, exports: { ...project.exports, triggers: { low: invalid } } });
  await assert.rejects(preview({ project: "./ungranted.yaml" }), /triggers\.low.*\$cleanup/);
  const stale = await preview(dev);
  assert.equal(stale.entry, "monitor");
  assert.deepEqual(stale.actions, ["inspect", "notify"]);
  assert.partialDeepStrictEqual(stale.rules, [{ name: "low", objects: ["account"] }]);
  assert.equal(await readFile(file("calls"), "utf8"), "");
  await put("probe.mjs", probe("stale"));
  await assert.rejects(host.manage("attach", { ...dev, revision: stale.revision }), /修订/);
  assert.equal(await readFile(file("calls"), "utf8"), "");
  await put("probe.mjs", probe("A"));
  await attach({ project: "./jr.yaml", entry: "manual" });
  await assert.rejects(host.submit("hidden", { run: { $cleanup: {} } }), /未绑定/);
  await assert.rejects(observe(1, 18), /未启用/);
  await host.submit("A", inspect);
  await result("A", "A");
  const initial = await attach(dev);
  const calls = () => readFile(file("calls"), "utf8");
  const before = await calls();
  await attach(dev);
  assert.equal(await calls(), before, "重复接入不能重新执行模块");
  const first = await notification(1, 19);
  await observe(2, 18);
  assert.equal((await host.list(0, 10)).total, 2);

  await put("probe.mjs", probe("B"));
  await until(async () => {
    const info = await host.manage("inspect", {});
    return "attachments" in info && info.attachments[0].revision !== initial;
  });
  await host.submit("B", inspect);
  await result("B", "B");
  await result("A", "A");
  await put("jr.yaml", { ...project, exports: { ...project.exports, services: {
    ...project.exports.services, monitor: { actions: ["inspect", "notify", "cleanup"], triggers: ["low"] },
  } } });
  await until(async () => {
    const info = await host.manage("inspect", {});
    return "attachments" in info && Boolean(info.attachments[0].error);
  });
  assert.doesNotMatch(await calls(), /forbidden/, "未授权动作不能先求值再回滚");
  await assert.rejects(host.submit("bypass", { run: { $cleanup: {} } }), /未绑定/);
  await host.submit("again", inspect);
  await result("again", "B");
  await put("jr.yaml", project);
  await mkdir(file("second"));
  await put("second/jr.yaml", { name: "other", defaultService: "manual",
    exports: { services: { manual: { actions: ["echo"] } }, actions: { echo: "./echo.mjs" } } });
  await put("second/echo.mjs", "export default value=>value");
  await attach({ project: "second/jr.yaml" });
  await assert.rejects(attach({ ...dev, name: "third" }), /冲突/);
  await host.close();
  await rename(file("access.log"), file("previous.log"));
  await checkLog("previous.log", first, 1);
  host = await openHost(config);
  await observe(3, 12);
  await observe(4, 30);
  const second = await notification(5, 17);
  assert.notEqual(second, first);
  await checkLog("access.log", second, 2);
  assert.deepEqual((await calls()).match(/notify:\d+/g), ["notify:19", "notify:17"]);
  await host.manage("detach", { name: "account" });
  await assert.rejects(observe(6, 17), /未启用/);
  await assert.rejects(host.submit("removed", inspect), /未绑定/);
  await assert.rejects(host.control("B", "rerun"), { statusCode: 409 });
  await result("A", "A");
  await host.submit("other", { run: { $echo: "ok" } });
  await result("other", "ok");
} finally {
  await host.close();
}
