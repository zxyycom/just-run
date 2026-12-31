import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { inspect } from "node:util";
import { loadActions } from "../../../local/requests.ts";
import { executeBatch } from "../../../execution/index.ts";
import { expandRequest } from "../../../dsl/request.ts";
import { createRuntime } from "../../../execution/runtime.ts";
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
  const { registry } = await loadActions(join(import.meta.dirname, "../jr.yaml"));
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
  const raw = json({ connections: [
    { chains: ["FixtureChain"], metadata: { process: "FixtureApp.exe", processPath: "C:\\FixtureDir\\Other.exe" } },
    { id: "FixtureID", chains: 42 },
  ], uploadTotal: 0 });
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

function serveFrame(io: ReturnType<typeof lab>, sample: unknown) {
  io.respond = path => {
    if (path === "/providers/proxies") return json({ providers: {} });
    if (path === "/proxies") return json({ proxies: {} });
    if (path === "/connections") return json(sample);
    throw Error("unexpected request");
  };
}

test("同帧两份进程名证据互不遮盖；异常只影响该字段，快慢读保留相同的流量和次序", async t => {
  const io = lab(t);
  const { withProcessEvidence } = await import("../observe.ts");
  const present = (name: string) => ({ state: "present", name });
  const missing = { state: "missing", name: null };
  const bad = { state: "invalid", name: null };
  const alpha = present("Alpha.exe");
  const beta = present("Beta.exe");
  const baker = present("Baker.exe");
  const spaced = present("Baker - Test.exe");
  const path = "C:\\FixtureDir\\Beta.exe";
  const cases = [
    [{ process: "Beta.exe", processPath: path }, beta, beta],
    [{ process: "Alpha.exe", processPath: path }, alpha, beta],
    [{ process: "BETA.EXE", processPath: path }, present("BETA.EXE"), beta],
    [{ process: "Alpha.exe" }, alpha, missing],
    [{ processPath: path }, missing, beta],
    [{ process: " Alpha.exe ", processPath: "/FixtureDir/Beta.exe" }, alpha, beta],
    [{ process: " UnKnOwN ", processPath: path }, missing, beta],
    [{ process: "Alpha.exe", processPath: "/FixtureDir/unknown" }, alpha, missing],
    [{ process: 42, processPath: path }, bad, beta],
    [{ process: "Alpha.exe", processPath: ["FixturePath"] }, alpha, bad],
    [{ process: {}, processPath: false }, bad, bad],
    [{ process: path, processPath: "D:/Program Files/FixtureDir/My App.exe" }, bad, present("My App.exe")],
    [{ process: "Alpha.exe --FixtureArg", processPath: "\\\\FixtureServer\\share\\Beta.exe" }, bad, beta],
    [{ process: "Able.exe", processPath: "C:\\Users\\Demo\\OneDrive - Lab\\Baker.exe" }, present("Able.exe"), baker],
    [{ process: "Baker - Test.exe", processPath: "C:/FixtureDir/Baker - Test.exe" }, spaced, spaced],
    [{ process: "Baker.exe", processPath: "/usr/bin/env ./helpers/Baker.exe" }, baker, bad],
    [{ process: "Baker.exe", processPath: "C:\\Windows\\System32\\cmd.exe/c .\\helpers\\Baker.exe" }, baker, bad],
    [{ process: "  ", processPath: null }, missing, missing],
  ] as const;
  const hosts = { host: "app.example", sniffHost: "sni.example" };
  const network = { network: "tcp", destinationIP: "192.0.2.1" };
  const flow = { id: "flow", start: "time", chains: ["leaf", "group"], rule: "Domain", rulePayload: "app.example" };
  const connections = cases.map(([names], index) => ({
    ...flow, upload: index, download: 0, metadata: { ...hosts, ...network, ...names },
  }));
  serveFrame(io, { ...frame, connections });
  const slow = (await withProcessEvidence.readController(t.signal)).connections;
  const fast = await withProcessEvidence.connectionReader()(t.signal);
  for (const sample of [slow, fast]) {
    assert.deepEqual(sample, {
      ...frame, connections: cases.map(([, fromProcess, fromPath], index) => ({
        ...flow, upload: index, download: 0, otherFieldsValid: true,
        metadata: { ...hosts, fromProcess, fromPath, ...(sample === slow ? network : {}) },
      })),
    });
    assert.doesNotMatch(JSON.stringify(sample), /Fixture/);
  }
  assert.deepEqual(io.requests, ["/providers/proxies", "/proxies", "/connections", "/connections"].map(get));
  assert.equal(io.identities, 2);
});

test("进程证据拒绝相对路径、URL 和命令行；默认投影仍只在缺名时回退", async t => {
  const io = lab(t);
  const { readController, connectionReader, withProcessEvidence } = await import("../observe.ts");
  const paths = [
    "FixtureDir/Beta.exe", "C:Beta.exe", "https://FixtureHost/Beta.exe", "file:///FixtureDir/Beta.exe",
    "C:\\FixtureDir\\Alpha.exe --out=Beta.exe", '"/FixtureDir/Alpha.exe" Beta.exe', "/FixtureDir/Alpha.exe /Beta.exe",
    "/usr/bin/runner ../helpers/Beta.exe", "/usr/bin/runner -x helpers/Beta.exe", "C:/FixtureDir/tool.exe/c helpers/Beta.exe",
    "C:/FixtureDir/", "/FixtureDir/..",
  ];
  serveFrame(io, { ...frame, connections: paths.map(processPath => ({ metadata: { processPath } })) });
  for (const sample of [(await withProcessEvidence.readController()).connections, await withProcessEvidence.connectionReader()()]) {
    assert.equal(sample.connections.length, paths.length);
    for (const row of sample.connections) assert.deepEqual(row?.metadata?.fromPath, { state: "invalid", name: null });
    assert.doesNotMatch(JSON.stringify(sample), /Fixture/);
  }

  serveFrame(io, { ...frame, connections: [
    { id: "relative", metadata: { processPath: paths[0] } },
    { id: "conflict", metadata: { process: "Alpha.exe", processPath: "C:/FixtureDir/Beta.exe" } },
    { id: "name", metadata: { process: "Alpha.exe", processPath: {} } },
    { id: "path", metadata: { process: [], processPath: "C:/FixtureDir/Beta.exe" } },
    { id: "unknown", metadata: { process: "unknown", processPath: "C:/FixtureDir/Beta.exe" } },
    { id: "unsafe", metadata: { process: "C:/FixtureDir/Beta.exe" } },
    { id: "command", metadata: { processPath: "C:/FixtureDir/Beta.exe --FixtureArg" } },
    { id: "argument", metadata: { processPath: "/usr/bin/env ./helpers/Baker.exe" } },
    { id: "spaced", metadata: { process: "Baker - Test.exe" } },
    { id: "directory", metadata: { processPath: "C:\\Users\\Demo\\OneDrive - Lab\\Baker.exe" } },
    { id: "relative-error", metadata: { process: 42, processPath: paths[0] } },
  ] });
  for (const sample of [(await readController()).connections, await connectionReader()()]) {
    assert.deepEqual(sample.connections.map(row => [row?.id, row?.metadata?.process, row?.metadata?.processPath]), [
      ["relative", null, "Beta.exe"], ["conflict", "Alpha.exe", null],
      ["name", "Alpha.exe", null], ["path", null, "Beta.exe"],
      ["unknown", "unknown", null], ["unsafe", null, null], ["command", null, null],
      ["argument", null, null], ["spaced", "Baker - Test.exe", null], ["directory", null, "Baker.exe"],
      ["relative-error", null, null],
    ]);
    assert.doesNotMatch(JSON.stringify(sample), /Fixture/);
  }
});

test("默认快帧只在其余字段正常时恢复名称类型错误的行", async t => {
  const io = lab(t);
  const { connectionReader, withProcessEvidence } = await import("../observe.ts");
  const flow = { id: "flow", start: "time", chains: ["leaf"], upload: 0, download: 3 };
  const path = { process: 42, processPath: "C:/FixtureDir/Baker.exe" };
  const name = { process: "Baker.exe", processPath: [] };
  const connections = [
    { ...flow, metadata: path },
    { ...flow, metadata: { ...path, network: {} } },
    { ...flow, metadata: { ...path, destinationIP: [] } },
    { ...flow, metadata: { ...name, network: {} } },
    { ...flow, metadata: name, upload: -1 },
    { ...flow, metadata: { ...name, network: "tcp", destinationIP: null } },
  ];
  serveFrame(io, { ...frame, connections });
  const legacy = await connectionReader()();
  assert.deepEqual(legacy.connections.map(row => row && [row.metadata?.process, row.metadata?.processPath]), [
    [null, "Baker.exe"], null, null, null, null, ["Baker.exe", null],
  ]);
  const sample = await withProcessEvidence.connectionReader()();
  assert.deepEqual(sample.connections.map(row => row?.otherFieldsValid), [true, false, false, false, false, true]);
  assert.partialDeepStrictEqual(sample.connections[1], { ...flow, metadata: { fromPath: { name: "Baker.exe" } } });
  for (const result of [legacy, sample]) assert.deepEqual([result.uploadTotal, result.downloadTotal], [0, 8]);
});

test("快帧裁剪网络字段前区分缺项与类型错误；坏计数不变成零或可归因流量", async t => {
  const io = lab(t);
  const { withProcessEvidence } = await import("../observe.ts");
  const read = withProcessEvidence.connectionReader();
  const metadata = { process: "Alpha.exe", host: "app.example" };
  const row = { id: "flow", upload: 0, download: 3, metadata };
  const badNetwork = { ...row, metadata: { ...metadata, network: { data: "FixtureNetwork" } } };
  const badIP = { ...row, metadata: { ...metadata, destinationIP: ["FixtureIP"] } };
  const badCount = { ...row, download: -1 };
  const badHost = { ...row, metadata: { ...metadata, host: {} } };
  serveFrame(io, { ...frame, connections: [row, badNetwork, badIP, badCount, badHost, { metadata }, null] });
  const sample = await read();
  assert.deepEqual([sample.uploadTotal, sample.downloadTotal], [0, 8]);
  assert.deepEqual(sample.connections.map(item => item && [
    item.otherFieldsValid, item.id, item.upload, item.download, item.metadata?.fromProcess.name,
  ]), [
    [true, "flow", 0, 3, "Alpha.exe"], [false, "flow", 0, 3, "Alpha.exe"], [false, "flow", 0, 3, "Alpha.exe"],
    [false, null, null, null, "Alpha.exe"], null, [true, null, null, null, "Alpha.exe"], null,
  ]);
  assert.doesNotMatch(JSON.stringify(sample), /Fixture/);
  for (const broken of [badNetwork, badIP, badCount, badHost, null]) {
    serveFrame(io, { ...frame, connections: [broken] });
    await assert.rejects(withProcessEvidence.readController(), error => {
      assert(error instanceof Error && "code" in error);
      assert.equal(error.code, invalid.code);
      assert.doesNotMatch(inspect(error), /Fixture/);
      return true;
    });
  }
  serveFrame(io, { connections: [row], uploadTotal: 0 });
  const slow = (await withProcessEvidence.readController()).connections;
  assert.deepEqual([slow.uploadTotal, slow.downloadTotal], [0, null]);
  await assert.rejects(read(), invalid);
  for (const badFrame of [{ uploadTotal: 0, downloadTotal: 1 }, { ...frame, uploadTotal: 0.5 }]) {
    serveFrame(io, badFrame);
    await assert.rejects(read(), invalid);
    await assert.rejects(withProcessEvidence.readController(), invalid);
  }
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
