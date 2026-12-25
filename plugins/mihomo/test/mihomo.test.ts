import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { inspect } from "node:util";
import { loadProject } from "../../project/loader.ts";
import { executeBatch } from "../../../packages/runtime/core/entrypoints.ts";
import { expandRequest } from "../../dsl/request.ts";
import { createRuntime } from "../../../packages/runtime/core/runtime.ts";
import { json, offline } from "./mihomo-fixture.ts";

function lab(t: TestContext) {
  const io = offline(t.mock);
  const platform = process.platform;
  Object.defineProperty(process, "platform", { value: "win32" });
  t.after(async () => {
    Object.defineProperty(process, "platform", { value: platform });
    await turn();
    io.verify();
  });
  return io;
}
const frame = { connections: null, uploadTotal: 0, downloadTotal: 8 };
const get = (path: string) => "GET " + path + " HTTP/1.1";
const invalid = { code: "MIHOMO_INVALID_RESPONSE" };
const denied = { code: "MIHOMO_DENIED" };
const aborted = { name: "AbortError", message: "Aborted" };

test("JR 预览和非法输入零读取；结果、进度与失败回执不带原文", async t => {
  const io = lab(t);
  const { registry } = await loadProject(join(import.meta.dirname, "../jr.yaml"));
  assert.deepEqual([...registry.keys()], ["mihomoSummary"]);
  assert.equal(registry.get("mihomoSummary")?.readOnly, true);
  const request = expandRequest({ run: { $mihomoSummary: {} } }, registry);
  await executeBatch({ registry, request }, true);
  const bad = expandRequest({ run: { $mihomoSummary: { url: "FixtureInput" } } }, registry);
  await assert.rejects(executeBatch({ registry, request: bad }), /schema/);
  assert.equal(io.identities, 0);
  assert.deepEqual(io.requests, []);

  const runtime = createRuntime(registry);
  const run = (id: string) => runtime.run(request.tasks, id);
  let now = 1700000000000;
  t.mock.method(Date, "now", () => now);
  // 摘要只计行；不应因为受信观测才使用的字段无效而失败。
  const raw = json({ connections: [{ chains: ["FixtureChain"] }, { id: "FixtureID", chains: 42 }], uploadTotal: 0 });
  io.respond = () => raw.slice(0, -1);
  const summary = run("summary");
  await turn();
  now += 100;
  io.sockets[0].push(raw.slice(-1));
  assert.deepEqual(await summary, [{ id: "default", result: {
    observedAt: 1700000000100, connectionCount: 2, uploadTotal: 0, downloadTotal: null,
  } }]);
  io.respond = () => json(frame);
  assert.partialDeepStrictEqual(await run("empty"), [{ result: { connectionCount: 0 } }]);
  io.respond = () => json({ uploadTotal: 0 });
  await assert.rejects(run("missing"), invalid);

  io.respond = () => undefined;
  const pending = run("denied");
  await turn();
  io.sockets.at(-1)!.destroy(Object.assign(Error("FixturePipe"), { code: "EACCES" }));
  await assert.rejects(pending, error => {
    assert(error instanceof Error && "code" in error);
    assert.equal(error.code, denied.code);
    assert.equal(error.message, denied.code);
    assert.doesNotMatch(inspect(error), /Fixture/);
    return true;
  });
  assert.doesNotMatch(JSON.stringify(runtime.snapshot()), /Fixture/);
  assert.deepEqual(io.requests, Array(4).fill(get("/connections")));
});

test("控制器逐帧校验后才继续；保留异键、组标记、末次零延迟和实走链", async t => {
  const io = lab(t);
  const { readController } = await import("../observe.ts");
  const leaf = { name: "leaf", type: "ss", history: [{ delay: 42 }, { delay: 0 }] };
  const source = { name: "set", vehicleType: "Compatible", proxies: [leaf], url: "FixtureURL" };
  const result = readController();
  await turn();
  assert.deepEqual(io.requests, [get("/providers/proxies")]);
  io.respond = path => path === "/proxies"
    ? json({ proxies: { key: leaf, other: { ...leaf, history: [], all: ["FixtureMember"], now: "new" } } })
    : json({ connections: [{ chains: ["old"], metadata: {
      processPath: "FixtureFolder/app.exe", sourceIP: "FixtureIP", network: "tcp", destinationIP: "192.0.2.1",
    } }] });
  io.sockets[0].push(json({ providers: { key: source } }));
  const sample = await result;
  assert.equal(sample.providers.providers.key.vehicleType, "Compatible");
  assert.equal(sample.proxies.proxies.key.name, "leaf");
  assert.deepEqual(sample.proxies.proxies.key.history, [{ delay: 0 }]);
  assert.deepEqual(sample.proxies.proxies.other.history, []);
  assert.deepEqual(sample.proxies.proxies.other.all, []);
  assert.deepEqual(sample.connections.connections[0].chains, ["old"]);
  assert.partialDeepStrictEqual(sample.connections.connections[0].metadata, {
    processPath: "app.exe", network: "tcp", destinationIP: "192.0.2.1",
  });
  assert.doesNotMatch(JSON.stringify(sample), /Fixture/);
  assert.equal(io.identities, 1);
  assert.deepEqual(io.requests, ["/providers/proxies", "/proxies", "/connections"].map(get));
  for (const status of [403, 200]) {
    io.respond = path => path === "/providers/proxies" ? json({ providers: {} }) : json({ proxies: { bad: {} } }, status);
    await assert.rejects(readController(), status === 403 ? denied : invalid);
  }
  assert.deepEqual(io.requests.slice(3), ["/providers/proxies", "/proxies", "/providers/proxies", "/proxies"].map(get));
  io.respond = path => path === "/connections" ? json({ connections: [{ chains: [1] }] }) : json({ providers: {}, proxies: {} });
  await assert.rejects(readController(), invalid);
});

test("慢读共享五秒；快读超时后只复用管道名，坏行保留总量和独立名称依据", async t => {
  const io = lab(t);
  const { connectionReader, readController } = await import("../observe.ts");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = readController();
  await turn();
  t.mock.timers.tick(3000);
  io.sockets[0].push(json({ providers: {} }));
  await turn();
  assert.equal(io.requests.length, 2);
  t.mock.timers.tick(2000);
  await assert.rejects(slow, { code: "MIHOMO_TIMEOUT" });
  const read = connectionReader();
  const pending = read();
  await turn();
  t.mock.timers.tick(5000);
  await assert.rejects(pending, { code: "MIHOMO_TIMEOUT" });
  io.respond = () => json({ ...frame, connections: [
    null, { upload: -1, metadata: { host: "unit.example" } },
    { id: "flow", chains: ["old"], metadata: { processPath: "https://FixtureHost/app.exe",
      network: 42, destinationIP: { invalid: true } } },
    { id: "flow", chains: ["new"], metadata: { process: "app", processPath: "FixtureFolder/app.exe" } },
  ] });
  const sample = await read();
  assert.equal(sample.downloadTotal, 8);
  assert.equal(sample.connections.length, 4);
  assert.equal(sample.connections[0], null);
  assert.equal(sample.connections[1]?.metadata?.host, "unit.example");
  assert.equal(sample.connections[1]?.upload, null);
  assert.partialDeepStrictEqual(sample.connections[2], { id: "flow", chains: ["old"] });
  assert.deepEqual(sample.connections[2]?.metadata, { host: null, sniffHost: null, process: null, processPath: null });
  assert.partialDeepStrictEqual(sample.connections[3], {
    id: "flow", chains: ["new"], metadata: { process: "app", processPath: null },
  });
  assert.doesNotMatch(JSON.stringify(sample), /Fixture/);
  for (const totals of [{}, { uploadTotal: -1, downloadTotal: 8 }, { uploadTotal: 0, downloadTotal: 1.5 }]) {
    io.respond = () => json({ connections: [], ...totals });
    await assert.rejects(read(), invalid);
  }
  assert.equal(io.identities, 2);
  io.respond = () => json(frame);
  await connectionReader()();
  assert.equal(io.identities, 3);
  assert.deepEqual(io.requests.slice(2), Array(6).fill(get("/connections")));
});

test("预取消零 I/O；身份在途和已收到部分正文时取消都释放资源，不回显原因", async t => {
  const io = lab(t);
  const { connectionReader, mixedPort, readController } = await import("../observe.ts");
  Object.defineProperty(process, "platform", { value: "linux" });
  await assert.rejects(readController(), { code: "MIHOMO_UNSUPPORTED" });
  Object.defineProperty(process, "platform", { value: "win32" });
  await assert.rejects(mixedPort(AbortSignal.abort("FixtureReason")), aborted);
  delete process.env.SystemRoot;
  await assert.rejects(mixedPort(), { code: "MIHOMO_UNAVAILABLE" });
  process.env.SystemRoot = "D:\\FixtureWindows";
  assert.equal(io.identities, 0);
  io.holdIdentity = true;
  const caller = new AbortController();
  const pending = readController(caller.signal);
  caller.abort("FixtureReason");
  await assert.rejects(pending, aborted);
  assert.equal(io.closed, 1);
  assert.equal(io.requests.length, 0);
  io.holdIdentity = false;
  io.respond = () => "HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\n{";
  const stream = new AbortController();
  const reading = connectionReader()(stream.signal);
  await turn();
  stream.abort("FixtureReason");
  await assert.rejects(reading, aborted);
  assert.equal(getEventListeners(stream.signal, "abort").length, 0);
});

test("身份输出流失败时终止子进程，等关闭后报告不可用", async t => {
  const io = lab(t);
  const { mixedPort } = await import("../observe.ts");
  io.identityStdoutError = Error("FixtureStdout");
  const caller = new AbortController();
  const failed = assert.rejects(mixedPort(caller.signal), {
    code: "MIHOMO_UNAVAILABLE", message: "MIHOMO_UNAVAILABLE",
  });
  await turn();
  // 如果实现没有停止身份进程，由夹具取消收尾，失败不会等到五秒时限。
  if (io.identityKills === 0) caller.abort();
  await failed;
  assert.equal(io.identityKills, 1);
  assert.equal(io.closed, 1);
  assert.deepEqual(io.requests, []);
});

test("只读数字端口；断管、拒绝、重定向、非 UTF-8、头和正文越限区分失败", async t => {
  const io = lab(t);
  const { mixedPort } = await import("../observe.ts");
  for (const port of [1, 65535, 0, 65536, "8080"]) {
    io.respond = () => json({ "mixed-port": port, secret: "FixtureConfig" });
    if (port === 1 || port === 65535) assert.equal(await mixedPort(), port);
    else await assert.rejects(mixedPort(), invalid);
  }
  const tooLarge = { code: "MIHOMO_TOO_LARGE" };
  const head = "HTTP/1.1 200 OK\r\n";
  // 若宽松解码成替换字符，这份响应仍能交付有效端口。
  const badEncoding = Buffer.from(json({ "mixed-port": 1234, ignored: "~" }));
  badEncoding[badEncoding.indexOf("~")] = 255;
  for (const [raw, code] of [
    [json("FixtureBody", 401), denied], [json({}, 302), invalid], [json({}, 503), invalid],
    [badEncoding, invalid],
    [head + "X: " + "x".repeat(16384) + "\r\n\r\n", tooLarge],
    [head + "Content-Length: 8388609\r\n\r\n", tooLarge],
  ] as const) {
    io.respond = () => raw;
    await assert.rejects(mixedPort(), code);
  }
  io.respond = () => undefined;
  const pending = mixedPort();
  await turn();
  io.sockets.at(-1)!.destroy();
  await assert.rejects(pending, { code: "MIHOMO_UNAVAILABLE" });
  assert.deepEqual(io.requests, Array(12).fill(get("/configs")));
});

test("叶延迟只请求选定键；503/504 为失败读数，不吞掉权限错误", async t => {
  const io = lab(t);
  const { leafDelay } = await import("../measure.ts");
  const url = "https://probe.example.org/";
  for (const [key, site] of [["DIRECT", url], ["../x", url], ["a", url + "x"], ["a", "https://127.0.0.1/"]]) {
    await assert.rejects(leafDelay(key, site, t.signal), invalid);
  }
  assert.equal(io.identities, 0);
  for (const status of [200, 503, 504, 403]) {
    io.respond = () => json({ delay: 42 }, status);
    const result = leafDelay("A #", url, t.signal);
    if (status === 403) await assert.rejects(result, denied);
    else assert.equal(await result, status === 200 ? 42 : 0);
  }
  io.respond = () => json(null);
  await assert.rejects(leafDelay("A #", url, t.signal), invalid);
  const line = get("/proxies/A%20%23/delay?url=https%3A%2F%2Fprobe.example.org%2F&timeout=4000&expected=200-399");
  assert.deepEqual(io.requests, Array(5).fill(line));
});

test("出口只经指定 CONNECT 与校验 TLS；拒绝、超限、重定向和取消不重试", async t => {
  const io = lab(t);
  const { queryExit } = await import("../measure.ts");
  await assert.rejects(queryExit(0, t.signal), invalid);
  await assert.rejects(queryExit(io.port, AbortSignal.abort("FixtureReason")), aborted);
  assert.equal(io.requests.length, 0);
  io.proxy = 407;
  await assert.rejects(queryExit(io.port, t.signal), { ...denied, stage: "proxy" });
  assert.equal(io.tls, 0);
  io.proxy = 200;
  io.respond = () => json("x".repeat(16382));
  assert.equal(await queryExit(io.port, t.signal), "x".repeat(16382));
  // 分块响应没有声明长度，必须按收到的字节数拒绝。
  io.respond = () => "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n"
    + "4001\r\n" + JSON.stringify("x".repeat(16383)) + "\r\n0\r\n\r\n";
  await assert.rejects(queryExit(io.port, t.signal), { code: "MIHOMO_TOO_LARGE" });
  io.respond = () => json({}, 302);
  await assert.rejects(queryExit(io.port, t.signal), { ...invalid, stage: "ipquery" });
  io.respond = () => "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 80\r\n\r\n{";
  const caller = new AbortController();
  const pending = queryExit(io.port, caller.signal);
  await turn();
  caller.abort("FixtureReason");
  await assert.rejects(pending, aborted);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  io.proxy = undefined;
  const timeout = queryExit(io.port, t.signal);
  await turn();
  t.mock.timers.tick(3000);
  io.sockets.at(-1)!.push("HTTP/1.1 200 Proxy\r\n\r\n");
  await turn();
  t.mock.timers.tick(2000);
  await assert.rejects(timeout, { code: "MIHOMO_TIMEOUT", stage: "ipquery" });
  const connect = "CONNECT api.ipquery.io:443 HTTP/1.1";
  assert.deepEqual(io.requests, [connect, ...Array(5).fill([connect, get("/?format=json")]).flat()]);
  assert.equal(io.identities, 0);
});

test("意外协议升级应拒绝并关闭连接", async t => {
  const io = lab(t);
  const { mixedPort } = await import("../observe.ts");
  io.respond = () => "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
  await assert.rejects(mixedPort(), invalid);
});
