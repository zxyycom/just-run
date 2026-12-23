import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { hash } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import https from "node:https";
import { Socket } from "node:net";
import { Duplex, PassThrough } from "node:stream";
import { mock } from "node:test";
import tls from "node:tls";

export function json(value: unknown, status = 200) {
  const body = JSON.stringify(value);
  return "HTTP/1.1 " + status + " Reply\r\nContent-Type: application/json\r\nContent-Length: "
    + Buffer.byteLength(body) + "\r\n\r\n" + body;
}

// 只替换身份进程和连接，保留 Node 的 HTTP 解析、分块、断流和取消。
export function offline(tracker: typeof mock = mock) {
  const io = {
    identities: 0, holdIdentity: false, closed: 0, proxy: 200, port: 1234,
    requests: [] as string[], sockets: [] as Duplex[], tls: 0, unexpected: 0,
    respond: (_path: string): string | Buffer | undefined => undefined,
  };
  const sid = "S-1-0-789";
  tracker.method(childProcess, "spawn", (file: string, args: string[], { signal }: { signal: AbortSignal }) => {
    assert.equal(file, "C:\\Windows\\System32\\whoami.exe");
    assert.deepEqual(args, ["/user", "/fo", "csv", "/nh"]);
    io.identities++;
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
    const close = () => {
      io.closed++;
      child.stdout.end('"FixtureOwner","' + sid + '"');
      child.emit("close", 0);
    };
    if (io.holdIdentity) signal.addEventListener("abort", () => setImmediate(close), { once: true });
    else queueMicrotask(close);
    return child;
  });
  const block = () => {
    io.unexpected++;
    throw Error("unexpected transport");
  };
  tracker.method(Socket.prototype, "connect", block);
  tracker.method(globalThis, "fetch", block);
  tracker.method(childProcess, "execFile", block);
  tracker.method(https.Agent.prototype, "createConnection", block);
  function stream(kind: "pipe" | "tunnel" | "tls") {
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        const line = chunk.toString().split("\r\n")[0];
        io.requests.push(line);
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
      assert.equal(options.socketPath, "\\\\.\\pipe\\verge-mihomo-production-" + hash("sha256", sid));
      return stream("pipe");
    }
    assert.equal(options.host, "127.0.0.1");
    assert.equal(Number(options.port), io.port);
    return tunnel = stream("tunnel");
  });
  tracker.method(tls, "connect", (options: tls.ConnectionOptions) => {
    io.tls++;
    assert.ok(tunnel);
    assert.equal(options.socket, tunnel);
    assert.equal(options.servername, "api.ipquery.io");
    assert.equal(options.rejectUnauthorized, true);
    return stream("tls");
  });
  return io;
}
