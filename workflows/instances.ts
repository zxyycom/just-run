// node workflows/instances.ts [just-run.min.mjs]。只在临时 JR_HOME 创建本机实例。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { connect, openClient } from "../src/client.ts";
import { connectInstance } from "../src/instances.ts";
import { object } from "../src/model.ts";
import { serve } from "../src/server.ts";
import { installHost } from "./idle-fixture.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr instances-"));
const file = (...parts: string[]) => join(lab.path, ...parts);
const home = process.env.JR_HOME = file("home");
const entry = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, "../src/cli.ts");
const env = {
  SystemRoot: process.env.SystemRoot, TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path, HOME: lab.path,
  USERPROFILE: lab.path, JR_HOME: home, JR_INVOKED_AS: "global-jr", JR_TEST_INVALID: randomUUID(),
};
const run = promisify(execFile);
async function cli(cwd: string, args: string[], input?: string) {
  const call = run(process.execPath, [entry, "service", ...args], { cwd, env, timeout: 30_000, windowsHide: true });
  call.child.stdin!.end(input);
  const { stdout } = await call;
  return JSON.parse(stdout);
}
async function listen(server: ReturnType<typeof createServer>) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  return "127.0.0.1:" + address.port;
}

const a = file("alpha");
const b = file("beta");
for (const dir of [a, b]) {
  await mkdir(dir);
  await writeFile(join(dir, "jr.yaml"), "exports: {cli: {service: ./missing.mjs}}");
}
const denied = { statusCode: 403 };
const offline = { code: 1, stdout: "", stderr: /连接被拒绝/ };
await assert.rejects(cli(a, ["health"]), { ...offline, stderr: /service configure/ });
await assert.rejects(connectInstance("../alpha"), /实例名/);
let leaked = false;
let stalled = false;
let stalledProbe = false;
const impostor = createServer((req, res) => {
  leaked ||= !!req.headers.authorization;
  if (stalled) {
    stalledProbe = req.url === "/health";
    return;
  }
  res.setHeader("X-Just-Run", "1");
  res.end(JSON.stringify({ service: "just-run", version: 1, instance: "other", admin: true }));
});
const address = await listen(impostor);
const setup = ["configure", "--listen", address, "--auto-start"];
let config: string;
try {
  config = (await cli(a, setup)).config;
  await assert.rejects(cli(a, setup), { ...offline, stderr: /不覆盖/ });
  await assert.rejects(cli(a, ["health", "--token-env", "JR_TEST_INVALID"]), { ...offline, stderr: /身份/ });
  stalled = true;
  let launched = false;
  await assert.rejects(openClient({ config, signal: AbortSignal.timeout(1000) }, {
    launch: async () => { launched = true; },
  }), { name: "TimeoutError" });
  assert(stalledProbe, "应在监听者收到探活后超时");
  assert(!launched, "探测超时不能启动实例");
  assert(!leaked, "身份核对失败前不得发送令牌");
} finally {
  await impostor[Symbol.asyncDispose]();
}

const existing = () => connectInstance("default", { connectOnly: true });
try {
  await assert.rejects(cli(a, ["manage", "preview-attach"]), offline);
  await assert.rejects(cli(a, ["manage", "observe", "--file", "-"], "dryRun: true"), offline);
  await assert.rejects(cli(a, ["manage", "inspect", "{}", "--file", "-"]), { ...offline, stderr: /只能指定一个/ });
  await assert.rejects(cli(a, ["health", "--token-env", "JR_TEST_INVALID"]), { ...offline, stderr: /管理员/ });
  await assert.rejects(cli(a, ["shutdown"]), offline);
  await assert.rejects(existing(), { refused: true });
  await assert.rejects(cli(a, ["health"]), { ...offline, stderr: /全局 JR 宿主/ });
  await assert.rejects(connect({ config, start: true }), /全局 JR 宿主/);
  const installed = await installHost(lab.path, process.argv[2]);
  // 另一安装环境复用同名实例和端口。缺少发行锁或锁的运行时不兼容，都不能借用前一个环境。
  const other = file("second");
  process.env.JR_HOME = join(other, "home");
  try {
    const { configureInstance } = await import("../src/instances.ts");
    await configureInstance("default", address, true);
    await assert.rejects(connectInstance("default"), /全局 JR 宿主/);
    const second = await installHost(other, process.argv[2]);
    assert.notEqual(second, installed);
    const lock = join(other, "home", "jr.lock");
    const original = await readFile(lock, "utf8");
    const incompatible = JSON.parse(original);
    incompatible.plugins["just-run"].runtime = "999.0.0";
    await writeFile(lock, JSON.stringify(incompatible));
    await assert.rejects(connectInstance("default"), /runtime.*999\.0\.0/);
    await writeFile(lock, original);
    const peer = await connectInstance("default");
    try {
      assert.partialDeepStrictEqual(peer.health.host, { entry: second, name: "default" });
    } finally {
      await peer.shutdown();
    }
  } finally {
    process.env.JR_HOME = home;
  }
  const results = await Promise.allSettled([a, b].map(cwd => cli(cwd, ["health"])));
  const [first, second] = results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  assert(first.admin && first.instance && first.instance === second.instance);
  assert.partialDeepStrictEqual(first.host, { entry: installed, name: "default", version: "1.2.3" });
  assert.equal(first.idle, undefined);
  if (!process.argv[2]) assert.equal(await readFile(join(dirname(config), "launches"), "utf8"), "1");
  const owner = await existing();
  assert.equal(owner.health.instance, first.instance);
  const empty = await owner.manage("inspect");
  assert(object(empty));
  assert.deepEqual(empty.plugins, []);
  assert.deepEqual(empty.attachments, []);
  await assert.rejects(openClient({ config }), { statusCode: 401 }, "普通请求不能自动读取管理密钥");
  await assert.rejects(connect({ connect: address }), { statusCode: 401 });
  await assert.rejects(cli(b, ["health", "--token-env", "JR_TEST_INVALID"]), { ...offline, stderr: /401/ });
  await assert.rejects(cli(b, ["health", "--instance", "missing"]), { ...offline, stderr: /service configure/ });
  const port = createServer();
  const alternate = await listen(port);
  await port[Symbol.asyncDispose]();
  await assert.rejects(cli(b, ["configure", "lab", "--listen", alternate, "--idle-timeout-ms", "0"]),
    { ...offline, stderr: /idleTimeoutMs/ });
  const manual = await cli(b, ["configure", "lab", "--listen", alternate, "--auto-start", "--idle-timeout-ms", "60000"]);
  assert.equal(manual.idleTimeoutMs, 60000);
  await assert.rejects(connectInstance("lab", { connectOnly: true }), { refused: true });
  const foreground = await serve(manual.config);
  try {
    const selected = await cli(a, ["health", "--instance", "lab"]);
    assert.equal(selected.idle, undefined, "前台进程不采用自动退出策略");
    assert.equal(selected.instance, foreground.instance);
    assert.notEqual(selected.instance, first.instance);
  } finally {
    await foreground.close();
  }

  // 在使用方目录读取文件；项目路径是给服务的绝对路径。确认预览后原样从 stdin 接入。
  const project = join(a, "jr.yaml");
  await writeFile(project, "name: alpha\ndefaultService: manual\nexports:\n  actions: {count: ./count.mjs}\n  services: {manual: {actions: [count]}}\n");
  await writeFile(join(a, "count.mjs"), "export default text => text.length;");
  await writeFile(join(b, "target.yaml"), "project: " + JSON.stringify(project));
  const preview = await cli(b, ["manage", "preview-attach", "--file", "target.yaml"]);
  assert.deepEqual(preview.plugins, []);
  assert(preview.preview.revision);
  await cli(b, ["manage", "attach", "--file", "-"], JSON.stringify({ project, revision: preview.preview.revision }));
  const signal = AbortSignal.abort();
  const request = { run: { $count: "hello" } };
  await assert.rejects(owner.submit("cancelled", request, undefined, undefined, signal), { name: "AbortError" });
  await owner.submit("sample", request);
  await assert.rejects(owner.query("sample", signal), { name: "AbortError" });
  assert.partialDeepStrictEqual(await owner.wait("sample"), { items: [{ result: 5 }] });
  await cli(b, ["manage", "detach", '{"name":"alpha"}']);
  await assert.rejects(owner.submit("after", request), /未绑定/);
  assert.partialDeepStrictEqual(await owner.list(), { total: 1 });
  assert.deepEqual(await cli(a, ["shutdown"]), { closed: true });
  await assert.rejects(existing(), { refused: true });
  // 同一构建的两份本地发行样例与独立入口轮流首调；全局宿主的版本和路径不随之改变。
  for (const [dir, version] of [[a, "2.0.0"], [b, "3.0.0"]] as const) {
    const local = join(dir, "just-run");
    await mkdir(local);
    const caller = join(local, "cli.mjs");
    await writeFile(join(local, "jr.yaml"), JSON.stringify({
      name: "just-run", version, exports: { cli: { "global-jr": "cli.mjs" } },
    }));
    await writeFile(caller, "await import(" + JSON.stringify(pathToFileURL(entry).href) + ");");
    const { stdout } = await run(process.execPath, [caller, "service", "health"], {
      cwd: dir, env, timeout: 30_000, windowsHide: true,
    });
    const current = JSON.parse(stdout);
    assert.partialDeepStrictEqual(current.host, { entry: installed, name: "default", version: "1.2.3" });
    assert.equal((await cli(dir === a ? b : a, ["health"])).instance, current.instance);
    assert.deepEqual(await cli(dir, ["shutdown"]), { closed: true });
    await assert.rejects(existing(), { refused: true });
    await assert.rejects(readFile(join(dir, "instances", "default", "service.yaml")), { code: "ENOENT" });
  }
  const next = await cli(b, ["start", "--config", config]);
  assert(next.admin && next.instance !== first.instance);
  assert.equal(next.host.entry, installed);
  assert.partialDeepStrictEqual(await (await existing()).query("sample"), { items: [{ result: 5 }] });
  console.log("空实例并发启动、拒绝假身份、跨项目复用、文件和标准输入、单次取消与显式重启通过");
} finally {
  const live = await existing().catch(error => { if (!error.refused) throw error; });
  if (live) await live.shutdown();
}

const legacy = file("legacy.json");
const ops = ["preview-attach", "attach", "detach", "subscribe", "unsubscribe"];
await writeFile(legacy, JSON.stringify({ listen: address, state: "old.json" }));
const old = await serve(legacy);
try {
  const client = await connect({ config: legacy });
  for (const op of ops) await assert.rejects(client.manage(op), denied);
} finally {
  await old.close();
}
await writeFile(legacy, JSON.stringify({ listen: address, state: "old.json", allowAttach: true }));
const allowed = await serve(legacy);
try {
  const client = await connect({ config: legacy });
  const plan = await client.manage("preview-attach", { project: join(a, "jr.yaml") });
  assert(object(plan) && object(plan.preview));
  assert.deepEqual(plan.preview.actions, ["count"]);
  assert.deepEqual(plan.plugins, []);
  assert.deepEqual(plan.attachments, []);
} finally {
  await allowed.close();
}
const tokenEnv = "JR_TEST_REPORT";
const adminTokenEnv = "JR_TEST_OWNER";
process.env[tokenEnv] = randomUUID();
process.env[adminTokenEnv] = randomUUID();
const pair = { source: "ledger", object: "A" };
const report = { ...pair, value: 19, sequence: 1 };
const auth = { adminTokenEnv, reporters: [{ tokenEnv, ...pair }] };
await writeFile(legacy, JSON.stringify({
  listen: address, state: "shared.json", log: "access.log", auth, init: { plugins: { count: "./alpha/count.mjs" } },
}));
const shared = await serve(legacy);
try {
  const reporter = await openClient({ connect: address, tokenEnv });
  assert.equal(reporter.health.admin, false);
  for (const op of [...ops, "inspect"]) await assert.rejects(reporter.manage(op), denied);
  await assert.rejects(reporter.shutdown(), denied);
  await assert.rejects(reporter.list(), denied);
  await assert.rejects(reporter.manage("observe", { ...report, object: "B" }), denied);
  await assert.rejects(reporter.manage("event", { ...pair, source: "other", sequence: 1 }), denied);
  const owner = await connect({ connect: address, tokenEnv: adminTokenEnv });
  await owner.manage("subscribe", { name: "low", objects: ["A"], actions: ["count"],
    when: { source: "ledger", below: 20, reset: 30 }, request: { run: { $count: "hello" } } });
  assert.deepEqual(await reporter.manage("observe", { ...report, dryRun: true }), { dryRun: true });
  assert.partialDeepStrictEqual(await owner.list(), { total: 0 });
  assert.deepEqual(await reporter.manage("observe", report), { accepted: true });
  assert.partialDeepStrictEqual(await owner.list(), { total: 1 });
  await owner.manage("subscribe", { name: "updated", objects: ["A"], actions: ["count"],
    when: { event: "ledger" }, request: { run: { $count: "update" } } });
  assert.deepEqual(await reporter.manage("event", { ...pair, sequence: 2 }), { accepted: true });
  assert.partialDeepStrictEqual(await owner.list(), { total: 2 });
  assert(!(await readFile(file("access.log"), "utf8")).includes(process.env[tokenEnv]!));
  console.log("无认证旧实例拒绝代码授权、上报主体限定来源与对象且不返回管理数据通过");
} finally {
  await shared.close();
}
