import { isIP, SocketAddress } from "node:net";
import { isObject, portNumber } from "./frames.ts";
import { checkCaller, fail, MihomoError, withPipe } from "./pipe.ts";

export type ConnectionEvidence = { readonly chains: readonly string[] };
export type VerificationOptions = {
  timeoutMs: number;
  verificationSignal?: AbortSignal;
  authorize: () => boolean;
};
export type ExitVerification = VerificationOptions & {
  allow: (evidence: ConnectionEvidence | null) => boolean;
};

// 只读取调用方在握手后仍持有的原连接，不取得发送或关闭它的能力。
export type OriginalConnection = {
  socket: {
    readonly encrypted: boolean;
    readonly authorized: boolean;
    readonly servername: string | false | null;
    readonly destroyed: boolean;
    readonly readable: boolean;
    readonly writable: boolean;
    readonly localAddress?: string;
    readonly localPort?: number;
    readonly remoteAddress: string | undefined;
    readonly remotePort: number | undefined;
  };
  proxyPort: number;
  host: string;
  port: number;
  startedAt: number;
};

function address(value: unknown) {
  if (typeof value !== "string" || value.includes("%")) return null;
  switch (isIP(value)) {
    case 4: return value;
    case 6: return new SocketAddress({ address: value, family: "ipv6" }).address.replace(/^::ffff:/, "");
    default: return null;
  }
}

function loopback(value: unknown) {
  const ip = address(value);
  if (ip !== "::1" && !ip?.startsWith("127.")) fail();
  return ip;
}

function sameHost(value: unknown, host: string) {
  return typeof value === "string" && value.length === host.length
    && /^[a-z0-9.-]+$/i.test(value) && value.toLowerCase() === host;
}

// 在读取独立调用方的策略或调用核验回调以前绑定原连接。时间窗看墙钟，预算看单调时钟。
export function bindConnection(original: OriginalConnection) {
  const boundAt = performance.now();
  const verifiedAt = Date.now();
  const { socket, startedAt, proxyPort, port, host: requested } = original;
  if (typeof requested !== "string" || requested.length > 253
    || !requested.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    || !Number.isSafeInteger(startedAt) || startedAt < 0 || startedAt > verifiedAt) fail();
  const host = requested.toLowerCase();
  const sourceIP = loopback(socket.localAddress);
  const sourcePort = portNumber(socket.localPort);
  const inboundIP = loopback(socket.remoteAddress);
  const inboundPort = portNumber(proxyPort);
  function current() {
    return original.socket === socket && original.startedAt === startedAt && original.proxyPort === proxyPort
      && original.host === requested && original.port === port
      && socket.authorized === true && socket.encrypted === true && sameHost(socket.servername, host)
      && socket.destroyed === false && socket.readable === true && socket.writable === true
      && address(socket.localAddress) === sourceIP && socket.localPort === sourcePort
      && address(socket.remoteAddress) === inboundIP && socket.remotePort === inboundPort;
  }
  requirePermission(current);
  return {
    sourceIP, sourcePort, inboundIP, inboundPort, host, port: portNumber(port), startedAt, verifiedAt, boundAt, current,
  };
}

function decimalPort(value: unknown) {
  const n = typeof value === "string" && /^\d{1,5}$/.test(value) ? Number(value) : value;
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 65535 ? n : null;
}

function label(value: unknown): value is string {
  return typeof value === "string" && value.length <= 1024 && !!value.trim() && value.isWellFormed() && !/\p{Cc}/u.test(value);
}

function inWindow(start: unknown, from: number, until: number) {
  if (typeof start !== "string"
    || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(start)) return false;
  const time = Date.parse(start);
  // Date.parse 会把 2 月 30 日滚到下月；只接受真实日历日期。
  const day = start.slice(0, 10);
  return time >= from && time <= until && new Date(day).toISOString().startsWith(day);
}

function match(frame: unknown, target: ReturnType<typeof bindConnection>): ConnectionEvidence | null {
  if (!isObject(frame) || !Array.isArray(frame.connections)) return null;
  const rows: unknown[] = frame.connections;
  let found;
  for (const row of rows) {
    if (!isObject(row) || !isObject(row.metadata)) return null;
    const metadata = row.metadata;
    // 先排除确定不同源的并发连接。不能用链、目标或时间筛掉同源冲突。
    const port = decimalPort(metadata.sourcePort);
    if (port && port !== target.sourcePort) continue;
    const ip = address(metadata.sourceIP);
    if (ip && ip !== target.sourceIP) continue;
    if (!ip || !port || found) return null;
    found = { row, metadata };
  }
  if (!found) return null;
  const { row, metadata } = found;
  const { id, start, chains } = row;
  if (!label(id) || rows.some(other => other !== row && isObject(other) && other.id === id)
    || !inWindow(start, target.startedAt, target.verifiedAt)
    || typeof metadata.network !== "string" || !/^tcp$/i.test(metadata.network)
    || !sameHost(metadata.host, target.host) || decimalPort(metadata.destinationPort) !== target.port
    || (metadata.inboundIP !== undefined && address(metadata.inboundIP) !== target.inboundIP)
    || (metadata.inboundPort !== undefined && decimalPort(metadata.inboundPort) !== target.inboundPort)
    || !Array.isArray(chains) || !chains.length || !chains.every(label)) return null;
  return { chains };
}

export function requirePermission(decide: () => boolean) {
  try {
    const allowed: unknown = decide();
    if (allowed === true) return;
    // JS 误传异步回调时仍拒绝，也不让其异常成为带原文的未处理拒绝。
    if (allowed instanceof Promise) void allowed.catch(() => {});
  } catch {
    // 策略错误与拒绝都停止，不传播调用方原文。
  }
  fail("DENIED");
}

export function verificationOptions(options: VerificationOptions, check: () => void) {
  if (!options) fail();
  const { authorize, timeoutMs, verificationSignal } = options;
  if (typeof authorize !== "function" || !Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647
    || (verificationSignal !== undefined && !(verificationSignal instanceof AbortSignal))) fail();
  function checkPermission() {
    check();
    requirePermission(authorize);
    check();
  }
  // 固定查询在 CONNECT 和 TLS 前也复核授权。计入复核耗时，不计原传输的等待。
  let remaining = timeoutMs;
  function checkSetup() {
    const start = performance.now();
    checkPermission();
    remaining = Math.max(0, remaining - (performance.now() - start));
  }
  function readLimit(boundAt: number) {
    return { deadline: boundAt + remaining, verificationSignal };
  }
  return { checkPermission, checkSetup, readLimit };
}

export async function readEvidence(
  target: ReturnType<typeof bindConnection>, signal: AbortSignal, options: ReturnType<typeof verificationOptions>,
) {
  const limit = options.readLimit(target.boundAt);
  function guard() {
    options.checkPermission();
    // 失去原连接是授权前提失效，不能与控制器返回的无效帧一样降为未知。
    requirePermission(target.current);
    checkCaller(signal);
  }
  guard();
  let evidence: ConnectionEvidence | null = null;
  try {
    evidence = await withPipe(signal, async read => {
      guard();
      // 401、403 已由管道拦截；取证时 407 同样是权限拒绝，不读正文。
      const frame = await read("/connections", [407]);
      if (frame === undefined) fail("DENIED");
      return match(frame, target);
    }, undefined, limit);
  } catch (error) {
    if (!(error instanceof MihomoError) || !["MIHOMO_TIMEOUT", "MIHOMO_UNAVAILABLE",
      "MIHOMO_TOO_LARGE", "MIHOMO_INVALID_RESPONSE"].includes(error.code)) throw error;
  }
  // 最后一次 await 之后再交付。授权和原连接检查本身也占用取证预算。
  function deliver() {
    guard();
    return limit.verificationSignal?.aborted || performance.now() >= limit.deadline ? null : evidence;
  }
  return { deliver, guard };
}

export async function verifyConnection(
  original: OriginalConnection, signal: AbortSignal, options: VerificationOptions,
): Promise<ConnectionEvidence | null> {
  if (!(signal instanceof AbortSignal)) fail();
  const check = () => checkCaller(signal);
  try {
    check();
    const target = bindConnection(original);
    const { deliver } = await readEvidence(target, signal, verificationOptions(options, check));
    return deliver();
  } catch (error) {
    check();
    if (error instanceof MihomoError) throw error;
    fail();
  }
}
