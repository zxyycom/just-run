import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import tls from "node:tls";
import { delay, portNumber } from "./frames.ts";
import { accepted, bounded, type Budget, checkCaller, fail, jsonBody, reply, withPipe } from "./pipe.ts";
import {
  bindConnection, type ExitVerification, readEvidence, requirePermission, verificationOptions,
} from "./verification.ts";

export {
  verifyConnection, type ConnectionEvidence, type ExitVerification, type OriginalConnection, type VerificationOptions,
} from "./verification.ts";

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

async function exit(port: number, signal: AbortSignal, input?: ExitVerification): Promise<unknown> {
  if (!(signal instanceof AbortSignal)) fail();
  let stage: "proxy" | "ipquery" | "verification" = input ? "verification" : "proxy";
  return bounded(signal, async budget => {
    const options = input && { ...verificationOptions(input, budget.check), allow: input.allow };
    if (options) {
      if (typeof options.allow !== "function") fail();
      options.checkSetup();
      stage = "proxy";
    }
    const startedAt = options ? Date.now() : 0;
    const socket = await tunnel(portNumber(port), budget);
    let secure: tls.TLSSocket | undefined;
    let agent: https.Agent | undefined;
    let request: http.ClientRequest | undefined;
    let response: http.IncomingMessage | undefined;
    try {
      if (options) {
        stage = "verification";
        options.checkSetup();
      }
      stage = "ipquery";
      budget.check();
      const connect = () => tls.connect({ socket, servername: host, rejectUnauthorized: true });
      if (options) {
        secure = connect();
        const lost = new AbortController();
        const disconnect = () => lost.abort();
        secure.once("error", disconnect).once("close", disconnect).once("end", disconnect);
        const live = AbortSignal.any([budget.signal, lost.signal]);
        await once(secure, "secureConnect", { signal: live });
        budget.check();
        if (secure.authorized !== true) fail("DENIED");
        stage = "verification";
        const target = bindConnection({ socket: secure, proxyPort: port, host, port: 443, startedAt });
        const { deliver, guard } = await readEvidence(target, live, options);
        const evidence = deliver();
        requirePermission(() => options.allow(evidence));
        guard();
        stage = "ipquery";
      }
      agent = new https.Agent({ maxCachedSessions: 0, keepAlive: false });
      // 已核验时只交回原 TLS 流，默认调用仍由 agent 在本次隧道内握手。
      agent.createConnection = () => secure ?? connect();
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
      secure?.destroy();
      socket.destroy();
    }
  }).catch((error: unknown) => {
    // 受信调用方需要区分建隧道失败与隧道内失败；不转发底层错误。
    if (error instanceof Error && error.name !== "AbortError") Object.assign(error, { stage });
    throw error;
  });
}

export function queryExit(port: number, signal: AbortSignal): Promise<unknown> {
  return exit(port, signal);
}

export async function queryExitWithVerification(
  port: number, signal: AbortSignal, options: ExitVerification,
): Promise<unknown> {
  if (signal instanceof AbortSignal) checkCaller(signal);
  if (!options) fail();
  return exit(port, signal, options);
}
