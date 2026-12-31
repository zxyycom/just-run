import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { hash } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { Socket } from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { mock, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import tls from "node:tls";
import { isDeepStrictEqual } from "node:util";

export function json(value: unknown, status = 200) {
  const body = JSON.stringify(value);
  return "HTTP/1.1 " + status + " Reply\r\nContent-Type: application/json\r\nContent-Length: "
    + Buffer.byteLength(body) + "\r\n\r\n" + body;
}

export function lab(t: TestContext) {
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

// 只替换身份进程和连接，保留 Node 的 HTTP 解析、分块、断流和取消。
export function offline(tracker: typeof mock = mock) {
  const io = {
    identities: 0, holdIdentity: false, identityStdoutError: undefined as Error | undefined, identityKills: 0,
    closed: 0, proxy: 200 as number | undefined, port: 1234, holdTLS: false, authorized: true,
    requests: [] as string[], sockets: [] as Duplex[], tls: 0, unexpected: [] as string[],
    verify() {
      assert.deepEqual(io.unexpected, []);
      assert.equal(io.identities, io.closed);
      assert(io.sockets.every(socket => socket.closed));
    },
    respond: (_path: string): string | Buffer | undefined => undefined,
  };
  // 插件会把底层错误转成安全码。另记越界尝试，防止负例把夹具失败当成预期错误。
  function block(operation: string): never {
    io.unexpected.push(operation);
    throw Error(operation);
  }
  tracker.method(Socket.prototype, "connect", () => block("socket"));
  tracker.method(globalThis, "fetch", () => block("fetch"));
  tracker.method(childProcess, "execFile", () => block("child process"));
  tracker.method(childProcess, "spawnSync", () => block("sync process"));
  tracker.method(https.Agent.prototype, "createConnection", () => block("direct HTTPS"));
  const previousRoot = process.env.SystemRoot;
  process.env.SystemRoot = "D:\\FixtureWindows";
  const restoreRoot = () => {
    if (previousRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = previousRoot;
  };
  const originalVerify = io.verify;
  io.verify = () => { try { originalVerify(); } finally { restoreRoot(); } };
  const sid = "S-1-0-789";
  tracker.method(childProcess, "spawn", (file: string, args: string[], { signal }: { signal: AbortSignal }) => {
    if (file !== "D:\\FixtureWindows\\System32\\whoami.exe" || !isDeepStrictEqual(args, ["/user", "/fo", "csv", "/nh"])) block("identity");
    io.identities++;
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      kill() {
        io.identityKills++;
        finish();
        return true;
      },
    });
    const close = () => {
      signal.removeEventListener("abort", finish);
      io.closed++;
      if (!child.stdout.destroyed) child.stdout.end('"FixtureOwner","' + sid + '"');
      child.emit("close", 0);
    };
    let closing = false;
    const finish = () => {
      if (closing) return;
      closing = true;
      setImmediate(close);
    };
    if (io.identityStdoutError) {
      const error = io.identityStdoutError;
      signal.addEventListener("abort", finish, { once: true });
      queueMicrotask(() => child.stdout.destroy(error));
    } else if (io.holdIdentity) {
      signal.addEventListener("abort", finish, { once: true });
    } else queueMicrotask(close);
    return child;
  });
  function stream(kind: "pipe" | "tunnel" | "tls") {
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        const line = chunk.toString().split("\r\n")[0];
        io.requests.push(line);
        if (kind === "tunnel" && io.proxy === undefined) return done();
        const response = kind === "tunnel" ? "HTTP/1.1 " + io.proxy + " Proxy\r\n\r\n" : io.respond(line.split(" ")[1]);
        if (response !== undefined) this.push(response);
        done();
      },
    });
    io.sockets.push(socket);
    return socket;
  }
  let tunnel: Duplex | undefined;
  tracker.method(http.Agent.prototype, "createConnection", (options: http.RequestOptions) => {
    if (options.socketPath) {
      if (options.socketPath !== "\\\\.\\pipe\\verge-mihomo-production-" + hash("sha256", sid)) block("named pipe");
      return stream("pipe");
    }
    if (options.host !== "127.0.0.1" || Number(options.port) !== io.port) block("proxy");
    return tunnel = stream("tunnel");
  });
  tracker.method(tls, "connect", (options: tls.ConnectionOptions) => {
    io.tls++;
    if (!tunnel || options.socket !== tunnel || options.servername !== "api.ipquery.io"
      || options.rejectUnauthorized !== true) block("TLS");
    const socket = Object.assign(stream("tls"), {
      encrypted: true, authorized: io.authorized, servername: options.servername,
      localAddress: "127.0.0.1", localPort: 42000, remoteAddress: "127.0.0.1", remotePort: io.port,
    });
    if (!io.holdTLS) queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  return io;
}
