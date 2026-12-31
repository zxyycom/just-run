import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { inspect } from "node:util";
import { json, lab } from "./mihomo-fixture.ts";

const now = 1700000000000;
const connect = "CONNECT api.ipquery.io:443 HTTP/1.1";
const read = "GET /connections HTTP/1.1";
const send = "GET /?format=json HTTP/1.1";
const aborted = { name: "AbortError", message: "Aborted" };
const denied = { code: "MIHOMO_DENIED", message: "MIHOMO_DENIED" };
const attempt = { timeoutMs: 100, authorize: () => true };
const strict = { ...attempt, allow: (proof: unknown) => proof !== null };
const proceed = { ...attempt, allow: () => true };

function setup(t: TestContext) {
  const io = lab(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now });
  t.mock.method(performance, "now", () => Date.now() - now);
  return io;
}

function original() {
  return {
    socket: {
      encrypted: true, authorized: true, servername: "unit.example", destroyed: false, readable: true, writable: true,
      localAddress: "127.0.0.1", localPort: 42000, remoteAddress: "::ffff:127.0.0.1", remotePort: 1234,
    },
    proxyPort: 1234, host: "unit.example", port: 8443, startedAt: now - 10,
  };
}

const metadata = {
  sourceIP: "::ffff:7f00:1", sourcePort: "42000", network: "tcp", host: "UNIT.EXAMPLE", destinationPort: "8443",
  inboundIP: "127.0.0.1", inboundPort: 1234, processPath: "C:/FixtureOwner/App.exe", inboundUser: "FixtureUser",
};
const chains = ["leaf", "inner", "outer"];
const row = { id: "FixtureID", start: "2023-11-15T06:13:19.990000001+08:00", chains, metadata };
const other = { ...row, id: "other", chains: ["other"], metadata: { ...metadata, sourcePort: 42001 } };
const exitRow = {
  ...row, start: new Date(now).toISOString(), metadata: { ...metadata, host: "api.ipquery.io", destinationPort: 443 },
};

test("独立核验按源端点区分并发，仅读一次、只返回实走链；普通快帧仍须累计量", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  const { connectionReader } = await import("../observe.ts");
  const caller = original();
  for (const now of ["old", "new"]) {
    io.respond = () => json({ connections: [other, row], proxies: { outer: { now } }, secret: "FixtureSecret" });
    assert.deepEqual(await verifyConnection(caller, t.signal, attempt), { chains });
    await assert.rejects(connectionReader()(t.signal), { code: "MIHOMO_INVALID_RESPONSE" });
  }
  caller.socket.localAddress = "::1";
  io.respond = () => json({ connections: [
    row, { ...other, metadata: { ...metadata, sourceIP: "0:0:0:0:0:0:0:1", sourcePort: 42000 } },
  ], uploadTotal: -1 });
  assert.deepEqual(await verifyConnection(caller, t.signal, attempt), { chains: ["other"] });
  assert.deepEqual(io.requests, Array(5).fill(read));
  assert.equal(io.identities, 5);
  assert.equal(io.tls, 0);
});

test("同源重复、冲突或缺项不能先筛掉再归因；身份、链、时间和目标必须同时成立", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  const stale = new Date(now - 11).toISOString();
  const future = new Date(now + 1).toISOString();
  const cases = [
    [], null, [row, row], [row, { ...row, id: "second", chains: [] }],
    [{ ...row, start: stale, id: "second" }, row],
    [row, { id: "second", metadata: { ...metadata, host: "other.example" } }],
    [{ metadata: { sourcePort: 42000 } }, row],
    [row, { ...row, metadata: { ...metadata, sourcePort: 42001 } }],
    ...[{ id: "" }, { id: 1 }, { start: stale }, { start: future }, { start: "2023-11-14" },
      { chains: [] }, { chains: [" "] }, { chains: ["leaf", 1] }, { chains: ["\ud800"] },
    ].map(bad => [{ ...row, ...bad }]),
    ...[{ sourceIP: "127.0.0.2" }, { sourcePort: "42000.0" }, { network: "udp" }, { host: "other.example" },
      { destinationPort: "8443x" }, { inboundIP: "192.0.2.1" }, { inboundPort: 1235 },
    ].map(bad => [{ ...row, metadata: { ...metadata, ...bad } }]),
    ...["id", "start", "chains", "metadata"].map(key => [{ ...row, [key]: undefined }]),
    ...["sourceIP", "sourcePort", "host", "network", "destinationPort"].map(key => [
      { ...row, metadata: { ...metadata, [key]: undefined } },
    ]),
  ];
  for (const connections of cases) {
    io.respond = () => json({ connections });
    assert.equal(await verifyConnection(original(), t.signal, attempt), null);
  }
  assert.deepEqual(io.requests, Array(cases.length).fill(read));
});

test("核验开始后才出现的行不能补证，普通读取失败也不重试或带出正文", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  const pending = verifyConnection(original(), t.signal, attempt);
  await turn();
  t.mock.timers.tick(20);
  io.sockets.at(-1)!.push(json({ connections: [{ ...row, start: new Date().toISOString() }] }));
  assert.equal(await pending, null);
  for (const reply of [
    json("FixtureRedirect", 302), json("FixtureBody", 503),
    "HTTP/1.1 200 OK\r\nContent-Length: 8388609\r\n\r\n",
  ]) {
    io.respond = () => reply;
    assert.equal(await verifyConnection(original(), t.signal, attempt), null);
  }
  assert.deepEqual(io.requests, Array(4).fill(read));
});

test("原连接须已校验、存活且连接指定的本地代理，独立调用不接管传输", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  for (const bad of [
    { encrypted: false }, { authorized: false }, { servername: "other.example" },
    { destroyed: true }, { readable: false }, { writable: false }, { localPort: 0 }, { remotePort: 1235 },
    { localAddress: "192.0.2.1" }, { remoteAddress: "::ffff:192.0.2.1" },
  ]) {
    const caller = original();
    Object.assign(caller.socket, bad);
    await assert.rejects(verifyConnection(caller, t.signal, attempt), /MIHOMO_/);
  }
  assert.equal(io.identities, 0);
  for (const change of ["source", "target"]) {
    const caller = original();
    const pending = verifyConnection(caller, t.signal, attempt);
    await turn();
    if (change === "source") caller.socket.localPort++;
    else caller.host = "changed.example";
    io.sockets.at(-1)!.push(json({ connections: [row] }));
    await assert.rejects(pending, denied);
  }
  assert.deepEqual(io.requests, [read, read]);
});

test("首次授权前已绑定 A，不能改用同目标的 B 或原地改写端点", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  io.respond = () => json({ connections: [row, other] });
  for (const change of ["socket", "port"]) {
    const caller = original();
    const second = { ...caller.socket, localPort: 42001 };
    await assert.rejects(verifyConnection(caller, t.signal, {
      ...attempt, authorize() {
        if (change === "socket") caller.socket = second;
        else caller.socket.localPort = second.localPort;
        return true;
      },
    }), denied);
  }
  const caller = original();
  await assert.rejects(verifyConnection(caller, t.signal, {
    timeoutMs: 10,
    get authorize() {
      caller.socket = { ...caller.socket, localPort: 42001 };
      return () => true;
    },
  }), denied);
  assert.equal(io.identities, 0);
  assert.deepEqual(io.requests, []);
});

test("交付前复核原连接期间发生父取消，不再交付已匹配的链", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  const parent = new AbortController();
  const caller = original();
  io.respond = () => json({ connections: [row] });
  Object.defineProperty(caller.socket, "remotePort", {
    get() {
      if (io.requests.length) parent.abort("FixtureReason");
      return caller.proxyPort;
    },
  });
  await assert.rejects(verifyConnection(caller, parent.signal, attempt), aborted);
  assert.deepEqual(io.requests, [read]);
});

test("只在原 TLS 校验后读证，决定前不发 GET；下一次默认调用不受影响", async t => {
  const io = setup(t);
  const { queryExitWithVerification, queryExit } = await import("../measure.ts");
  io.holdTLS = true;
  const decisions: unknown[] = [];
  const pending = queryExitWithVerification(io.port, t.signal, {
    ...attempt, timeoutMs: 10, allow(proof) {
      decisions.push([proof, io.requests.slice()]);
      return proof !== null;
    },
  });
  await turn();
  assert.deepEqual(io.requests, [connect]);
  assert.equal(io.identities, 0);
  assert.equal(io.tls, 1);
  // 握手等待只占用固定查询的五秒总时限。
  t.mock.timers.tick(30);
  io.sockets.at(-1)!.emit("secureConnect");
  await turn();
  assert.deepEqual(io.requests, [connect, read]);
  io.respond = () => json("result");
  io.sockets.at(-1)!.push(json({ connections: [exitRow] }));
  assert.equal(await pending, "result");
  assert.deepEqual(decisions, [[{ chains }, [connect, read]]]);
  io.holdTLS = false;
  assert.equal(await queryExit(io.port, t.signal), "result");
  assert.equal(io.identities, 1);
  assert.equal(io.tls, 2);
  assert.deepEqual(io.requests, [connect, read, send, connect, send]);
});

test("未知或映射不符可严格停止；允许未知也只发一次，重定向不跟随", async t => {
  const io = setup(t);
  const { queryExitWithVerification } = await import("../measure.ts");
  io.respond = () => json({ connections: [] });
  await assert.rejects(queryExitWithVerification(io.port, t.signal, strict), { ...denied, stage: "verification" });
  io.respond = () => json({ connections: [exitRow] });
  await assert.rejects(queryExitWithVerification(io.port, t.signal, { ...attempt, allow: () => false }), denied);
  const decisions: unknown[] = [];
  io.respond = path => path === "/connections" ? json({ connections: [row] }) : json("FixtureRedirect", 302);
  await assert.rejects(queryExitWithVerification(io.port, t.signal, {
    ...attempt, allow(proof) { decisions.push(proof); return true; },
  }), { code: "MIHOMO_INVALID_RESPONSE", stage: "ipquery" });
  assert.deepEqual(decisions, [null]);
  assert.deepEqual(io.requests, [connect, read, connect, read, connect, read, send]);
  assert.equal(io.tls, 3);
});

test("授权是独立前提：发起、身份解析后、发送前均可撤回；策略错误不外泄", async t => {
  const io = setup(t);
  const { queryExitWithVerification, verifyConnection } = await import("../measure.ts");
  const reject = { ...proceed, authorize: () => false };
  await assert.rejects(queryExitWithVerification(io.port, t.signal, reject), denied);
  await assert.rejects(verifyConnection(original(), t.signal, reject), denied);
  await assert.rejects(verifyConnection(original(), AbortSignal.abort("FixtureReason"), reject), aborted);
  for (const timeoutMs of [-1, 0.5, Infinity, 2147483648]) {
    await assert.rejects(queryExitWithVerification(io.port, t.signal, { ...proceed, timeoutMs }), {
      code: "MIHOMO_INVALID_RESPONSE",
    });
  }
  assert.deepEqual([io.identities, io.requests], [0, []]);
  let approved = true;
  const pending = verifyConnection(original(), t.signal, { ...attempt, authorize: () => approved });
  approved = false;
  await assert.rejects(pending, denied);
  assert.equal(io.identities, 1);
  assert.deepEqual(io.requests, []);
  approved = true;
  io.respond = () => json({ connections: [exitRow] });
  await assert.rejects(queryExitWithVerification(io.port, t.signal, {
    ...attempt, authorize: () => approved, allow() { approved = false; return true; },
  }), denied);
  await assert.rejects(queryExitWithVerification(io.port, t.signal, {
    ...attempt, allow() { throw Error("FixtureSecret"); },
  }), error => {
    assert(error instanceof Error && "code" in error);
    assert.deepEqual({ code: error.code, message: error.message }, denied);
    assert.doesNotMatch(inspect(error), /Fixture|127\.0\.0\.1|api\.ipquery/);
    return true;
  });
  assert.deepEqual(io.requests, [connect, read, connect, read]);
});

test("取证权限拒绝优先于子时限和宽松策略；父取消优先于拒绝", async t => {
  const io = setup(t);
  const { queryExitWithVerification } = await import("../measure.ts");
  let decisions = 0;
  const options = { ...attempt, allow() { decisions++; return true; } };
  io.identityStdoutError = Object.assign(Error("FixtureOwner"), { code: "EACCES" });
  await assert.rejects(queryExitWithVerification(io.port, t.signal, options), denied);
  io.identityStdoutError = undefined;
  for (const status of [401, 403, 407]) {
    io.respond = () => {
      t.mock.timers.setTime(Date.now() + attempt.timeoutMs);
      return json("FixtureSecret", status);
    };
    await assert.rejects(queryExitWithVerification(io.port, t.signal, options), { ...denied, stage: "verification" });
  }
  const parent = new AbortController();
  io.respond = () => {
    parent.abort("FixtureReason");
    return json("FixtureSecret", 403);
  };
  await assert.rejects(queryExitWithVerification(io.port, parent.signal, options), aborted);
  assert.equal(decisions, 0);
  assert.deepEqual(io.requests, [connect, ...Array(4).fill([connect, read]).flat()]);
});

test("正文断流不能掩盖请求的权限拒绝，独立与宽松入口都停止", async t => {
  const io = setup(t);
  const { verifyConnection, queryExitWithVerification } = await import("../measure.ts");
  io.respond = path => path === "/connections" ? json({ connections: [row] }).slice(0, -1) : json("result");
  let decisions = 0;
  const options = { ...attempt, allow() { decisions++; return true; } };
  for (const code of ["EACCES", "EPERM", "ERR_ACCESS_DENIED", "ECONNRESET"]) {
    const result = verifyConnection(original(), t.signal, attempt);
    await turn();
    io.sockets.at(-1)!.destroy(Object.assign(Error("FixtureSecret"), { code }));
    if (code === "ECONNRESET") assert.equal(await result, null);
    else await assert.rejects(result, denied);
  }
  for (const cancel of [false, true]) {
    const parent = new AbortController();
    const result = queryExitWithVerification(io.port, parent.signal, options);
    await turn();
    t.mock.timers.setTime(Date.now() + attempt.timeoutMs);
    io.sockets.at(-1)!.destroy(Object.assign(Error("FixtureSecret"), { code: "EACCES" }));
    if (cancel) parent.abort("FixtureReason");
    await assert.rejects(result, cancel ? aborted : { ...denied, stage: "verification" });
  }
  assert.equal(decisions, 0);
  assert.deepEqual(io.requests, [read, read, read, read, connect, read, connect, read]);
});

test("握手失败或取证时失去原连接，均不发送或重连", async t => {
  const io = setup(t);
  const { queryExitWithVerification } = await import("../measure.ts");
  io.authorized = false;
  await assert.rejects(queryExitWithVerification(io.port, t.signal, proceed), { ...denied, stage: "ipquery" });
  io.authorized = true;
  io.holdTLS = true;
  const handshake = queryExitWithVerification(io.port, t.signal, proceed);
  await turn();
  io.sockets.at(-1)!.destroy(Error("FixtureTLS"));
  await assert.rejects(handshake, { code: "MIHOMO_UNAVAILABLE", stage: "ipquery" });
  assert.equal(io.identities, 0);
  io.holdTLS = false;
  const pending = queryExitWithVerification(io.port, t.signal, proceed);
  await turn();
  io.sockets.at(-2)!.destroy();
  await assert.rejects(pending, { code: "MIHOMO_UNAVAILABLE" });
  assert.deepEqual(io.requests, [connect, connect, connect, read]);
  assert.equal(io.tls, 3);
});

test("取证前曾失去原端点，即使后来恢复也不能把拒绝当作未知继续", async t => {
  const io = setup(t);
  const { queryExitWithVerification } = await import("../measure.ts");
  io.respond = () => json("result");
  let changed = false;
  const pending = queryExitWithVerification(io.port, t.signal, {
    ...proceed, authorize() {
      if (io.closed && !changed) {
        changed = true;
        const socket = io.sockets.at(-1)!;
        Object.assign(socket, { localPort: 42001 });
        queueMicrotask(() => Object.assign(socket, { localPort: 42000 }));
      }
      return true;
    },
  });
  await assert.rejects(pending, denied);
  assert.equal(changed, true);
  assert.deepEqual(io.requests, [connect]);
});

test("子超时或取消先释放身份或管道，未知仍由原操作决定；零预算不读", async t => {
  const io = setup(t);
  const { queryExitWithVerification } = await import("../measure.ts");
  const decisions: unknown[] = [];
  const options = { ...attempt, allow(proof: unknown) {
    decisions.push([proof, io.identities - io.closed, io.sockets.filter(s => !s.destroyed).length]);
    return true;
  } };
  io.holdIdentity = true;
  io.respond = path => path === "/connections" ? json({ connections: [row] }).slice(0, -1) : json("result");
  const timeout = queryExitWithVerification(io.port, t.signal, options);
  await turn();
  assert.equal(io.identities, 1);
  t.mock.timers.tick(100);
  assert.equal(await timeout, "result");
  io.holdIdentity = false;
  const child = new AbortController();
  const pending = queryExitWithVerification(io.port, t.signal, { ...options, verificationSignal: child.signal });
  await turn();
  child.abort("FixtureRead");
  assert.equal(await pending, "result");
  assert.equal(getEventListeners(child.signal, "abort").length, 0);
  await assert.rejects(queryExitWithVerification(io.port, t.signal, { ...strict, timeoutMs: 0 }), denied);
  assert.deepEqual(decisions, [[null, 0, 2], [null, 0, 2]]);
  assert.deepEqual(io.requests, [connect, send, connect, read, send, connect]);
  assert.equal(io.identities, 2);
});

for (const phase of ["首次", "交付前"]) {
  test(phase + "授权耗尽预算时，独立核验只给未知，严格查询零发送", async t => {
    const io = setup(t);
    const { verifyConnection, queryExitWithVerification } = await import("../measure.ts");
    const decisions: unknown[] = [];
    for (const fixed of [false, true]) {
      const offset = io.requests.length;
      let elapsed = false;
      const options = {
        timeoutMs: 10,
        authorize() {
          if (!elapsed && (phase === "首次" || io.requests.slice(offset).includes(read))) {
            elapsed = true;
            t.mock.timers.tick(11);
          }
          return true;
        },
        allow(proof: unknown) { decisions.push(proof); return proof !== null; },
      };
      io.respond = path => path === "/connections"
        ? json({ connections: [fixed ? { ...exitRow, start: new Date().toISOString() } : row] }) : json("result");
      if (fixed) await assert.rejects(queryExitWithVerification(io.port, t.signal, options), denied);
      else assert.equal(await verifyConnection(original(), t.signal, options), null);
      assert.equal(elapsed, true);
    }
    assert.deepEqual(decisions, [null]);
    assert.equal(io.identities, phase === "首次" ? 0 : 2);
    assert.deepEqual(io.requests, phase === "首次" ? [connect] : [read, connect, read]);
  });
}

test("首轮授权已用的时间从在途管道期限扣除，交付前的拒绝优先于到期", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  const pending = verifyConnection(original(), t.signal, {
    timeoutMs: 10, authorize() {
      if (!io.identities) t.mock.timers.tick(6);
      return true;
    },
  });
  await turn();
  t.mock.timers.tick(4);
  await turn();
  const expired = io.sockets[0].closed;
  t.mock.timers.tick(6);
  assert.equal(await pending, null);
  assert.equal(expired, true);
  io.respond = () => json({ connections: [row] });
  await assert.rejects(verifyConnection(original(), t.signal, {
    timeoutMs: 10, authorize() {
      if (io.requests.length < 2) return true;
      t.mock.timers.tick(11);
      return false;
    },
  }), denied);
});

test("父取消停止握手、取证或决策；五秒总时限不会被子预算延长", async t => {
  const io = setup(t);
  const { queryExitWithVerification } = await import("../measure.ts");
  const decisions: unknown[] = [];
  for (const phase of ["tls", "read", "decision", "timeout"]) {
    const parent = new AbortController();
    io.holdTLS = phase === "tls";
    io.respond = () => phase === "decision" ? json({ connections: [exitRow] }) : undefined;
    const pending = queryExitWithVerification(io.port, parent.signal, {
      ...proceed, timeoutMs: 9000, allow(proof) { decisions.push(proof); parent.abort("FixtureReason"); return true; },
    });
    const settled = assert.rejects(pending, phase === "timeout" ? { code: "MIHOMO_TIMEOUT" } : aborted);
    await turn();
    if (phase === "timeout") t.mock.timers.tick(5000);
    else if (phase !== "decision") parent.abort("FixtureReason");
    await settled;
    assert.equal(getEventListeners(parent.signal, "abort").length, 0);
  }
  assert.deepEqual(decisions, [{ chains }]);
  assert.deepEqual(io.requests, [connect, connect, read, connect, read, connect, read]);
});

test("独立取证沿用调用方预算而非五秒；到期未知与父取消不同", async t => {
  const io = setup(t);
  const { verifyConnection } = await import("../measure.ts");
  const first = verifyConnection(original(), t.signal, { ...attempt, timeoutMs: 8000 });
  await turn();
  t.mock.timers.tick(6000);
  io.sockets.at(-1)!.push(json({ connections: [row] }));
  assert.deepEqual(await first, { chains });
  const pending = verifyConnection(original(), t.signal, attempt);
  await turn();
  t.mock.timers.tick(100);
  assert.equal(await pending, null);
  const parent = new AbortController();
  const cancelled = verifyConnection(original(), parent.signal, attempt);
  await turn();
  parent.abort("FixtureReason");
  await assert.rejects(cancelled, aborted);
  assert.deepEqual(io.requests, [read, read, read]);
  assert.equal(io.tls, 0);
});
