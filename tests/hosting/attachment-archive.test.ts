import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { hostFixture, waitForReceipt, type Host } from "../support/host.ts";
import { attach } from "./attachment.ts";

const record = 'import {appendFileSync} from "node:fs"; const log = s => appendFileSync(process.env.JR_HOME + "/calls", s);';
const target = { manifest: "consumer/jr.yaml", alias: "meter" };
const pkg = "consumer/node_modules/meter/";
const old = 'export default "A";';
const job = { run: { $job: {} } };
const replacement = 'export default () => "B";';
const objectFile = (data: string) => "jobs.json.grants/objects/" + hash("sha256", data);

async function expect(host: Host, id: string, result?: string) {
  const batch = await waitForReceipt(host, id);
  assert.partialDeepStrictEqual(batch, result === undefined
    ? { id, status: "unconfirmed" } : { id, status: "done", items: [{ result }] });
}

async function meter(t: TestContext) {
  const { file, put, open, close } = await hostFixture(t);
  const log = () => readFile(file("home/calls"), "utf8");
  const grant = (id: string) => file("jobs.json.grants/" + id + ".json");
  await put("home/calls", "");
  await put("host.json", { state: "jobs.json", log: "access.log" });
  await put("consumer/jr.yaml", { plugins: { meter: { package: "meter" } } });
  await put("consumer/package.json", { dependencies: { meter: "1.0.0" } });
  await put(pkg + "package.json", { name: "meter", version: "1.0.0", dependencies: { label: "*" } });
  await put(pkg + "jr.yaml", {
    resources: ["unit.txt"], defaultService: "main", plugins: { send: "./send.mjs" },
    exports: { services: { main: { actions: ["job", "echo"] } }, actions: { job: "./run.yaml", echo: "./echo.mjs" } },
  });
  await put(pkg + "unit.txt", "kg");
  await put(pkg + "echo.mjs", "export default x => x;");
  await put(pkg + "run.yaml", "run: {$send: 17}");
  await put(pkg + "node_modules/label/package.json", { name: "label", main: "label.mjs" });
  await put(pkg + "node_modules/label/label.mjs", old);
  await put(pkg + "send.mjs", record + `
    import label from "label";
    import {readFileSync} from "node:fs";
    log(label);
    export default async (value, ctx) => {
      log("发"); await ctx.save(value); throw Error("合成断线");
    };
    export function resume(ticket) {
      log("查"); return label + ticket + readFileSync(new URL("./unit.txt", import.meta.url), "utf8");
    }
  `);
  return { file, put, open, close, grant, log };
}

test("当前归档缺件不能借用安装目录，同一授权其他动作仍可用", async t => {
  const { file, open, close } = await meter(t);
  let host = await open();
  await attach(host, target);
  await close();
  await rename(file(objectFile(old)), file("missing"));
  host = await open();
  await assert.rejects(host.submit("no-fallback", job), /未绑定/);
  await host.submit("sibling", { run: { $echo: "ok" } });
  await expect(host, "sibling", "ok");
});

test("离线后旧授权缺失或归档换件不误载；补齐后用冻结依赖和资源续查，终态不再加载旧实现", async t => {
  const { file, put, open, close, grant, log } = await meter(t);
  let host = await open();
  const first = await attach(host, target);
  await host.submit("old", job);
  await expect(host, "old");
  await put(pkg + "send.mjs", replacement);
  const second = await attach(host, target);
  await close();
  await rename(grant(first), file("held"));
  await rename(file("consumer"), file("offline"));

  // 旧授权暂缺，B 仍能接受新单。旧动作不得借用 B 续查。
  host = await open();
  await expect(host, "old");
  await host.submit("new", job);
  await expect(host, "new", "B");
  await close();
  await rename(file("held"), grant(first));

  const blob = objectFile(old);
  assert.equal(await readFile(file(blob), "utf8"), old);
  await put(blob, record + 'log("误载");export default "X";');
  host = await open();
  await expect(host, "old");
  await close();
  assert.doesNotMatch(await log(), /误载|查/);

  await put(blob, old);
  host = await open();
  await expect(host, "old", "A17kg");
  await close();
  assert.equal((await log()).match(/发|查/g)?.join(""), "发查");

  // 终态回执不依赖旧件，也不应再次求值旧实现。当前授权缺失不能被下一次保存遗忘。
  await rename(grant(second), file("held"));
  host = await open();
  await expect(host, "old", "A17kg");
  await assert.rejects(host.submit("blocked", job), /未绑定/);
  await close();
  await rename(file("held"), grant(second));
  host = await open();
  await host.submit("repaired", job);
  await expect(host, "repaired", "B");
  assert.equal((await log()).match(/A/g)?.length, 2, "A 只在接入与续查时导入");
});

test("换规则后离线重开：旧批、退役待办和新轮次各用本轮绑定，回调不串版", async t => {
  const { file, put, open, close } = await hostFixture(t);
  let now = 100;
  const clock = { now: () => now, schedule: () => () => {} };
  await put("poll.yaml", { state: "poll.json", log: "access.log", init: { limits: { gate: 1 } } });
  const host = await open("poll.yaml", clock);
  await host.manage("pause-limit", { name: "gate" });
  const poll = (at: number) => put("source/jr.yaml", {
    name: "clock", defaultService: "main", limits: { gate: 1 },
    exports: {
      actions: { tick: { module: "./tick.mjs", uses: { gate: 1 }, callbacks: { "/time": {} } },
        bridge: { module: "./tick.mjs#bridge", slots: ["/from"] }, stamp: "./tick.mjs#stamp" },
      services: { main: { actions: ["tick", "bridge", "stamp"], triggers: ["poll"] } },
      triggers: { poll: { objects: ["meter"], when: { at, every: 10 },
        request: { run: { $tick: { at: "$trigger.at", time: { $bridge: {} } } } } } },
    },
  });
  async function activate(version: string) {
    // stamp 仅在替换实参中出现，不能从当下激活的动作表补查。
    await put("source/tick.mjs", record + `
      export default async ({at, time}, ctx) => {
        log("${version}");
        return "${version}:" + await ctx.call(time, {from: {$stamp: at}});
      };
      export const bridge = ({from}, ctx) => ctx.call(from);
      export const stamp = at => "${version}" + at;
    `);
    await attach(host, { manifest: "source/jr.yaml" });
  }
  await poll(100);
  await activate("X");
  now = 110;
  await activate("Y");
  const info = await host.manage("inspect", {});
  assert("triggers" in info && info.triggers[0].pending === 110);
  const original = info.triggers[0].lastId;
  assert(original);
  await poll(125);
  await activate("Z");
  await close();
  await rename(file("source"), file("shelved"));

  // 旧规则的 110 已登记，120 不再触发。新规则到 125 才首次触发。
  now = 125;
  const restored = await open("poll.yaml", clock);
  await restored.manage("resume-limit", { name: "gate" });
  await expect(restored, original, "X:X100");
  const end = performance.now() + 5000;
  while ((await restored.list(0, 3)).total < 3) {
    if (performance.now() > end) assert.fail("未恢复只由待办引用的 Y 或新规则 Z");
    await delay(10);
  }
  const { items, total } = await restored.list(0, 3);
  assert.equal(total, 3);
  for (const [at, result] of [[110, "Y:Y110"], [125, "Z:Z125"]] as const) {
    const row = items.find(batch => batch.trigger?.at === at);
    assert(row);
    await expect(restored, row.id, result);
  }
  await close();
  assert.deepEqual([...(await readFile(file("home/calls"), "utf8"))].sort(), ["X", "Y", "Z"]);
});
