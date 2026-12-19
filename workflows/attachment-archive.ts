// node workflows/attachment-archive.ts。只使用临时目录内的本机合成包、票据与宿主。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../src/host.ts";
import { object } from "../src/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-archive-"));
const file = (name: string) => join(lab.path, name);
process.env.JR_HOME = lab.path;
async function put(path: string, value: unknown) {
  await mkdir(dirname(file(path)), { recursive: true });
  await writeFile(file(path), typeof value === "string" ? value : JSON.stringify(value));
}

const config = file("service.yaml");
const log = () => readFile(file("calls"), "utf8");
const record = 'import {appendFileSync} from "node:fs"; const log = s => appendFileSync(process.env.JR_HOME + "/calls", s);';
const target = { project: "consumer/jr.yaml", alias: "meter" };
await put("calls", "");
await put("service.yaml", { state: "jobs.json", log: "access.log" });
await put("consumer/jr.yaml", { plugins: { meter: { package: "meter" } } });
await put("consumer/package.json", { dependencies: { meter: "1.0.0" } });
const pkg = "consumer/node_modules/meter/";
await put(pkg + "package.json", { name: "meter", version: "1.0.0", dependencies: { label: "*" } });
await put(pkg + "jr.yaml", {
  resources: ["unit.txt"], defaultService: "main", plugins: { send: "./send.mjs" },
  exports: { services: { main: { actions: ["job", "echo"] } }, actions: { job: "./run.yaml", echo: "./echo.mjs" } },
});
await put(pkg + "unit.txt", "kg");
await put(pkg + "echo.mjs", record + 'log("E");export default x=>x');
await put(pkg + "run.yaml", "run: {$send: 17}");
await put(pkg + "node_modules/label/package.json", { name: "label", main: "label.mjs" });
const old = 'export default "A";';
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

let host = await openHost(config);
async function attach(input: { project: string; alias?: string } = target) {
  const result = await host.manage("preview-attach", input);
  assert("preview" in result && object(result.preview) && typeof result.preview.revision === "string");
  const revision = result.preview.revision;
  await host.manage("attach", { ...input, revision });
  return revision;
}
async function expect(id: string, result?: string) {
  const end = Date.now() + 5000;
  for (;;) {
    const batch = await host.query(id);
    if (!["queued", "running"].includes(batch.status)) {
      assert.partialDeepStrictEqual(batch, result === undefined
        ? { id, status: "unconfirmed" } : { id, status: "done", items: [{ result }] });
      return;
    }
    if (Date.now() > end) assert.fail("等待回执超时：" + id);
    await delay(10);
  }
}
const job = { run: { $job: {} } };
try {
  const first = await attach();
  await host.submit("old", job);
  await expect("old");
  const replacement = record + 'log("B");export default () => "B";';
  await put(pkg + "send.mjs", replacement);
  const second = await attach();
  assert.notEqual(first, second);
  await attach();
  assert.equal((await log()).match(/E/g)?.length, 1, "切版不重新导入未变化的动作");
  assert.equal((await log()).match(/B/g)?.length, 1, "重复接入不求值");
  await host.close();

  // 当前版本仍在安装目录，但归档缺件不能回退到它；同一授权下的 echo 不受影响。
  const grant = (id: string) => file("jobs.json.grants/" + id + ".json");
  await rename(grant(first), file("held"));
  const objectFile = (data: string) => "jobs.json.grants/objects/" + hash("sha256", data);
  await rename(file(objectFile(replacement)), file("missing"));
  host = await openHost(config);
  await assert.rejects(host.submit("no-fallback", job), /未绑定/);
  await host.submit("sibling", { run: { $echo: "ok" } });
  await expect("sibling", "ok");
  await host.close();
  await rename(file("missing"), file(objectFile(replacement)));
  await rename(file("consumer"), file("offline"));

  // 旧授权暂缺，B 仍能接受新单。旧动作不得借用 B 续查。
  host = await openHost(config);
  await expect("old");
  await host.submit("new", job);
  await expect("new", "B");
  await host.close();
  await rename(file("held"), grant(first));

  // 同路径换件：若摘要检查晚于 import，合成包会在日志中留下痕迹。
  const blob = objectFile(old);
  assert.equal(await readFile(file(blob), "utf8"), old);
  await put(blob, record + 'log("误载");export default "X";');
  host = await openHost(config);
  await expect("old");
  await host.close();
  assert.doesNotMatch(await log(), /误载|查/);

  await put(blob, old);
  host = await openHost(config);
  await expect("old", "A17kg");
  await expect("new", "B");
  await host.close();
  assert.equal((await log()).match(/发|查/g)?.join(""), "发查");

  // 终态回执不依赖旧件，也不应再次求值旧实现。当前授权缺失不能被下一次保存遗忘。
  await rename(grant(second), file("held"));
  host = await openHost(config);
  await expect("old", "A17kg");
  await assert.rejects(host.submit("blocked", job), /未绑定/);
  await host.close();
  await rename(file("held"), grant(second));
  host = await openHost(config);
  await host.submit("repaired", job);
  await expect("repaired", "B");
  assert.equal((await log()).match(/A/g)?.length, 2, "A 只在接入与续查时导入");
  console.log("离线旧票续查、包依赖与资源冻结、换件拒载、授权缺件隔离及补回通过");
} finally {
  await host.close();
}

// X 已入批但被额度拦住，Y 只存在于下一轮待办中，Z 是当前绑定。
// stamp 仅出现在回调的替换实参里，须按该批授权恢复，不能借用 Y 或 Z。
let now = 100;
const clock = { now: () => now, schedule: () => () => {} };
const tick = (at: string | number) => ({ run: { $tick: { at, time: { $bridge: {} } } } });
await put("poll.yaml", { state: "poll.json", log: "access.log", init: { limits: { gate: 1 } } });
await put("source/jr.yaml", {
  name: "clock", defaultService: "main", limits: { gate: 1 },
  exports: {
    actions: { tick: { module: "./tick.mjs", uses: { gate: 1 }, callbacks: { "/time": {} } },
      bridge: { module: "./tick.mjs#bridge", slots: ["/from"] }, stamp: "./tick.mjs#stamp" },
    services: { main: { actions: ["tick", "bridge", "stamp"], triggers: ["poll"] } },
    triggers: { poll: { objects: ["meter"], when: { at: 100, every: 10 }, request: tick("$trigger.at") } },
  },
});
const open = () => openHost(file("poll.yaml"), clock);
host = await open();
try {
  await host.manage("pause-limit", { name: "gate" });
  for (const version of ["X", "Y", "Z"]) {
    await put("source/tick.mjs", `
      export default async ({at, time}, ctx) => {
        try { return "${version}:" + await ctx.call(time, {from: {$stamp: at}}); }
        catch (error) {
          if (/\\$stamp.*未绑定实例/.test(error.message)) return "denied";
          throw error;
        }
      };
      export const bridge = ({from}, ctx) => ctx.call(from);
      export const stamp = at => "${version}" + at;
    `);
    await attach({ project: "source/jr.yaml" });
    now = 110;
  }
  const info = await host.manage("inspect", {});
  assert("triggers" in info && info.triggers[0].pending === 110);
  await host.close();
  await rename(file("source"), file("shelved"));
  host = await open();
  await host.manage("resume-limit", { name: "gate" });
  const end = Date.now() + 5000;
  while ((await host.list(0, 3)).total < 2) {
    if (Date.now() > end) assert.fail("未恢复只由待办引用的 Y");
    await delay(10);
  }
  const [x, y] = (await host.list(0, 3)).items;
  await expect(x.id, "X:X100");
  await expect(y.id, "Y:Y110");
  await host.submit("current", tick(120));
  await expect("current", "Z:Z120");
  await host.manage("subscribe", { name: "limited", actions: ["tick", "bridge"], objects: ["meter"],
    when: { event: "check" }, request: tick(130) });
  const final = await host.manage("event", { source: "check", object: "meter", sequence: 1 });
  assert("triggers" in final);
  const limited = final.triggers.find(rule => rule.name === "limited")?.lastId;
  assert(limited);
  await expect(limited, "denied");
  assert.deepEqual(final.plugins.filter(p => p.available).map(p => p.name).sort(), ["bridge", "stamp", "tick"]);
  console.log("原批、仅待办引用和当前绑定分别恢复，终态释放旧副本通过");
} finally {
  await host.close();
}
