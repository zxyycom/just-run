// node workflows/external-lease.ts：外部进程和托管工作竞争同一份资源。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { promisify } from "node:util";
import { connect } from "../src/client.ts";
import { object } from "../src/model.ts";
import { createScheduler } from "../src/scheduler.ts";
import { serve } from "../src/server.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-lease-"));
process.env.JR_HOME = join(lab.path, "home");
const config = join(lab.path, "service.yaml");
async function listenOnLoopback(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return "127.0.0.1:" + address.port;
}
const probe = createServer();
const listen = await listenOnLoopback(probe);
await probe[Symbol.asyncDispose]();
await writeFile(join(lab.path, "task.mjs"), "export default input => input.src;");
await writeFile(config, JSON.stringify({
  listen, state: "state.json",
  init: { limits: { gpu: 1 }, plugins: { task: { module: "./task.mjs", slots: ["/src"], uses: { gpu: 1 } } } },
}));

const run = (args: string[]) => promisify(execFile)(process.execPath, args, {
  cwd: lab.path, windowsHide: true, timeout: 10000,
  env: { SystemRoot: process.env.SystemRoot, JR_HOME: process.env.JR_HOME, JR_INVOKED_AS: "global-jr" },
});

async function work(id: string, input: string, expected: string) {
  const job = run([join(import.meta.dirname, "external-lease-worker.ts"), config, id, input]);
  const { stdout } = await job;
  const report: unknown = JSON.parse(stdout);
  assert(object(report) && report.id === id && report.pid === job.child.pid);
  assert.equal(report.result, expected);
  assert(report.initial === "granted" || report.initial === "queued");
  return { id, pid: report.pid, initial: report.initial, result: report.result };
}

// 保留独立 CLI 申请后退出、由管理方核实和归还的恢复路径。
const ticket = (id: string) => ({ id, owner: "worker-" + id });
const acquire = (id: string) => ({ ...ticket(id), op: "acquire", uses: { gpu: 1 } });
function status(id: string, result: unknown) {
  assert(object(result) && result.id === id && result.owner === ticket(id).owner);
  return result.status;
}
async function compete(id: string) {
  const cli = join(import.meta.dirname, "../src/cli.ts");
  const { stdout } = await run([cli, "service", "manage", "--config", config, "lease", JSON.stringify(acquire(id))]);
  return status(id, JSON.parse(stdout));
}

// 任一方失败也要等另一子进程退出，再释放实例与临时目录。
async function pair<T>(a: Promise<T>, b: Promise<T>) {
  const [left, right] = await Promise.allSettled([a, b]);
  if (left.status === "rejected") throw left.reason;
  if (right.status === "rejected") throw right.reason;
  return [left.value, right.value];
}

// 从有效的排队状态出发，只改共享池暂停标记，防止接回后漏发或永久挂起。
{
  const limits = { gpu: 1 };
  const scheduler = createScheduler(limits);
  assert.throws(() => scheduler.externalLease({ ...acquire("rejected"), priority: 0 }), { statusCode: 400 });
  assert.equal(scheduler.externalLease({ ...ticket("rejected"), op: "query" }).status, "missing");
  assert.equal(scheduler.externalLease(acquire("holder")).status, "granted");
  assert.equal(scheduler.externalLease(acquire("waiting")).status, "queued");
  for (const pause of [false, true]) {
    scheduler.pauseLimit("gpu", pause);
    const snapshot = scheduler.snapshot();
    const restored = createScheduler(limits, snapshot);
    assert.equal(restored.externalLease({ ...ticket("waiting"), op: "query" }).status, "queued");
    assert.throws(() => createScheduler(limits, { ...snapshot, pausedLimits: pause ? [] : ["gpu"] }),
      /外部额度排队状态与共享池不一致/);
  }
}

let service = await serve(config);
try {
  let client = await connect({ config });
  async function lease(id: string, op: "acquire" | "query" | "cancel" | "release") {
    const input = op === "acquire" ? acquire(id) : { ...ticket(id), op };
    return status(id, await client.manage("lease", input));
  }

  const [a, b] = await pair(work("left", "hello", "olleh"), work("right", "world", "dlrow"));
  assert.notEqual(a.pid, b.pid);
  const [leader, waiter] = a.initial === "granted" ? [a, b] : [b, a];
  assert.deepEqual([leader.initial, waiter.initial], ["granted", "queued"]);
  const events = (await readFile(join(lab.path, "business"), "utf8")).trim().split("\n");
  assert.deepEqual(events, [leader, waiter].flatMap(({ pid }) => ["start " + pid, "end " + pid]));
  assert.partialDeepStrictEqual(await client.manage("inspect"), { usage: { gpu: 0 } });
  console.log("外部业务各执行一次，峰值 1", leader, waiter, events);

  // 只丢已受理的响应，避免查原号时服务还没有处理申请。
  {
    const dropped: number[] = [];
    await using relay = createServer((req, res) => {
      const upstream = request("http://" + listen + req.url, {
        method: req.method, headers: { ...req.headers, host: listen }, signal: AbortSignal.timeout(5000),
      }, reply => {
        if (req.method === "POST" && req.url === "/manage/lease") {
          dropped.push(reply.statusCode!);
          reply.resume();
          return res.destroy();
        }
        res.writeHead(reply.statusCode!, reply.headers);
        reply.pipe(res);
      });
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
    });
    const remote = await connect({ connect: await listenOnLoopback(relay) });
    await assert.rejects(remote.manage("lease", acquire("lost")), { refused: false });
    assert.deepEqual(dropped, [200]);
  }
  assert.equal(await lease("lost", "query"), "granted");
  assert.partialDeepStrictEqual(await client.manage("inspect"), { usage: { gpu: 1 } });
  assert.equal(await lease("lost", "release"), "released");
  console.log("lost 申请响应丢失，按原号查到 granted，占用 1，归还 released");

  const results = await pair(compete("a"), compete("b"));
  const [first, second] = results[0] === "granted" ? ["a", "b"] : ["b", "a"];
  assert.deepEqual(results.sort(), ["granted", "queued"]);
  assert.equal(await lease(first, "cancel"), "granted");
  assert.equal(await lease(second, "release"), "queued");
  assert.equal(await lease(first, "release"), "released");
  assert.equal(await lease(second, "query"), "granted");

  // 两种超限都返回 exceeded，只有降额前已排队的编号要保留终态。
  assert.equal(await lease("cancel", "acquire"), "queued");
  assert.equal(await lease("cancel", "cancel"), "cancelled");
  assert.equal(await lease("lowered", "acquire"), "queued");
  await client.manage("set-limit", { name: "gpu", value: 0 });
  assert.equal(await lease("lowered", "query"), "exceeded");
  assert.equal(await lease(second, "query"), "granted");
  assert.equal(await lease("retry", "acquire"), "exceeded");
  assert.equal(await lease("retry", "query"), "missing");
  await client.manage("set-limit", { name: "gpu", value: 1 });
  assert.equal(await lease("retry", "acquire"), "queued");

  // 用同一条等待任务检验：调用端结束补件，排队跨过重启后，回执中的引用仍可取回。
  const bytes = Buffer.from([0, 255]);
  const job = { run: { $task: { src: { $file: "-" } } } };
  const queued = await client.submit("work", job, lab.path, { stdin: { open: () => Readable.from([bytes]) } });
  assert.equal(queued.status, "queued");

  const previous = client.health.instance;
  await service.close();
  await service.closed;
  service = await serve(config);
  client = await connect({ config });
  assert.notEqual(client.health.instance, previous);
  assert.equal(await lease(second, "query"), "granted");
  assert.equal(await lease(first, "release"), "released");
  assert.equal(await lease("cancel", "acquire"), "cancelled");
  assert.equal(await lease("lowered", "acquire"), "exceeded");
  assert.equal(await lease(second, "acquire"), "granted");
  assert.equal(await lease("retry", "query"), "queued");
  assert.equal(await lease("retry", "acquire"), "queued");
  await assert.rejects(client.manage("lease", { ...acquire(second), uses: { gpu: 2 } }), { statusCode: 409 });
  await assert.rejects(client.manage("lease", { id: second, owner: "other", op: "release" }), { statusCode: 409 });
  assert.partialDeepStrictEqual(await client.manage("inspect"), { usage: { gpu: 1 } });

  assert.equal(await lease(second, "release"), "released");
  assert.equal(await lease("retry", "query"), "granted");
  assert.equal((await client.query("work")).status, "queued");
  assert.equal(await lease("retry", "release"), "released");
  const sha256 = hash("sha256", bytes);
  assert.partialDeepStrictEqual(await client.wait("work", AbortSignal.timeout(5000)), {
    status: "done", items: [{ result: { sha256, size: bytes.length } }],
  });
  const output = join(lab.path, "received");
  await client.download(sha256, output);
  assert.deepEqual(await readFile(output), bytes);
  assert.partialDeepStrictEqual(await client.manage("inspect"), { usage: { gpu: 0 } });
  console.log("双 CLI 争用、超限分流、跨重启原号重试与归还、托管任务取件通过");
} finally {
  await service.close();
  await service.closed;
}
