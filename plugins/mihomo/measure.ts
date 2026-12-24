import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import tls from "node:tls";
import { delay, portNumber } from "./frames.ts";
import { accepted, bounded, type Budget, fail, jsonBody, reply, withPipe } from "./pipe.ts";

const reserved = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "DNS", "GLOBAL"]);
const privateSuffix = new Set([
  "localhost", "local", "internal", "home", "lan", "localdomain", "invalid", "test",
  "example", "onion", "alt", "arpa", "corp", "intranet", "private",
]);

// 不让 URL 解析器替调用方修正端口、用户信息、路径、大小写或数字地址。
function publicRoot(url: string) {
  const host = /^https:\/\/([a-z0-9.-]{1,80})\/$/.exec(url)?.[1];
  if (!host) return false;
  const parts = host.split(".");
  const suffix = parts.at(-1)!;
  return parts.length > 1 && /^[a-z]+$/.test(suffix) && !privateSuffix.has(suffix)
    && parts.every(part => !part.startsWith("xn--") && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part));
}

export async function leafDelay(name: string, url: string, signal: AbortSignal) {
  if (!(signal instanceof AbortSignal) || typeof name !== "string" || !name.trim() || name.length > 1024
    || !name.isWellFormed() || reserved.has(name) || /^\.{1,2}$|[/\\\p{Cc}]/u.test(name)
    || typeof url !== "string" || !publicRoot(url)) fail();
  const query = new URLSearchParams({ url, timeout: "4000", expected: "200-399" });
  return withPipe(signal, async read => {
    const frame = await read(`/proxies/${encodeURIComponent(name)}/delay?${query}`, [503, 504]);
    return frame === undefined ? 0 : delay(frame);
  });
}

const host = "api.ipquery.io";
const limits = { maxHeaderSize: 8192, insecureHTTPParser: false };

function tunnel(port: number, budget: Budget) {
  return new Promise<Socket>((resolve, reject) => {
    const target = host + ":443";
    const request = http.request({
      ...limits, host: "127.0.0.1", port, method: "CONNECT", path: target,
      headers: { Host: target }, agent: false, signal: budget.signal,
    });
    request.on("error", reject);
    request.once("connect", (response, socket, head) => {
      try {
        budget.check();
        if (response.statusCode === 407) fail("DENIED");
        accepted(response.statusCode);
        if (head.length) fail();
        resolve(socket);
      } catch (error) {
        socket.destroy();
        reject(error);
      }
    });
    request.end();
  });
}

export async function queryExit(port: number, signal: AbortSignal): Promise<unknown> {
  if (!(signal instanceof AbortSignal)) fail();
  let stage: "proxy" | "ipquery" = "proxy";
  return bounded(signal, async budget => {
    const socket = await tunnel(portNumber(port), budget);
    stage = "ipquery";
    let agent: https.Agent | undefined;
    let request: http.ClientRequest | undefined;
    let response: http.IncomingMessage | undefined;
    try {
      budget.check();
      agent = new https.Agent({ maxCachedSessions: 0, keepAlive: false });
      // 只允许在本次 CONNECT 移交的流上建立 TLS。
      agent.createConnection = () => tls.connect({ socket, servername: host, rejectUnauthorized: true });
      request = https.request({
        ...limits, hostname: host, path: "/?format=json", method: "GET",
        headers: { Accept: "application/json" }, agent, signal: budget.signal,
      });
      response = await reply(request);
      accepted(response.statusCode);
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers["content-type"] ?? "")) fail();
      return await jsonBody(response, 16 * 1024, budget);
    } finally {
      response?.destroy();
      request?.destroy();
      agent?.destroy();
      socket.destroy();
    }
  }).catch((error: unknown) => {
    // 受信调用方需要区分建隧道失败与隧道内失败；不转发底层错误。
    if (error instanceof Error && error.name !== "AbortError") Object.assign(error, { stage });
    throw error;
  });
}
