import childProcess from "node:child_process";
import { hash } from "node:crypto";
import { addAbortListener } from "node:events";
import http from "node:http";
import { win32 } from "node:path";

type Failure = "UNSUPPORTED" | "UNAVAILABLE" | "DENIED" | "TIMEOUT" | "TOO_LARGE" | "INVALID_RESPONSE";

class MihomoError extends Error {
  readonly code: `MIHOMO_${Failure}`;
  constructor(reason: Failure) {
    const code = `MIHOMO_${reason}` as const;
    super(code);
    this.code = code;
  }
}

export function fail(reason: Failure = "INVALID_RESPONSE"): never {
  throw new MihomoError(reason);
}

export function isInvalidResponse(error: unknown) {
  return error instanceof MihomoError && error.code === "MIHOMO_INVALID_RESPONSE";
}

function classify(error: unknown): never {
  if (error instanceof MihomoError) throw error;
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    switch (error.code) {
      case "EACCES": case "EPERM": fail("DENIED");
      case "ETIMEDOUT": fail("TIMEOUT");
      case "HPE_HEADER_OVERFLOW": fail("TOO_LARGE");
    }
    if (error.code.startsWith("HPE_")) fail();
  }
  fail("UNAVAILABLE");
}

export type Budget = { signal: AbortSignal; check(): void };

// 调用方的取消原因和底层异常都不能穿过公开边界。同步解码也算入总时限。
export async function bounded<T>(caller: AbortSignal | undefined, run: (budget: Budget) => Promise<T>) {
  if (caller !== undefined && !(caller instanceof AbortSignal)) fail();
  const stop = new AbortController();
  const timeoutMs = 5000;
  const deadline = performance.now() + timeoutMs;
  using cancel = caller && addAbortListener(caller, () => stop.abort());
  const timer = setTimeout(() => stop.abort(), timeoutMs);
  function check() {
    if (caller?.aborted) throw new DOMException("Aborted", "AbortError");
    if (stop.signal.aborted || performance.now() >= deadline) fail("TIMEOUT");
  }
  try {
    check();
    if (process.platform !== "win32") fail("UNSUPPORTED");
    const result = await run({ signal: stop.signal, check });
    check();
    return result;
  } catch (error) {
    check();
    classify(error);
  } finally {
    clearTimeout(timer);
  }
}

// Verge 服务模式只按执行用户解析一条管道。取消也要等子进程及其输出关闭。
async function servicePipe({ signal, check }: Budget) {
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !win32.isAbsolute(systemRoot) || !/^[a-z]:[\\/]/i.test(systemRoot)) fail("UNAVAILABLE");
  const child = childProcess.spawn(win32.join(systemRoot, "System32", "whoami.exe"), ["/user", "/fo", "csv", "/nh"], {
    windowsHide: true, stdio: ["ignore", "pipe", "ignore"], signal,
  });
  let output = "";
  let failure: Error | undefined;
  function stopReading(error: Error) {
    if (failure) return;
    failure = error;
    child.kill();
  }
  child.on("error", error => { failure ??= error; });
  child.stdout.on("error", stopReading);
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    if (failure) return;
    if (output.length + chunk.length > 4096) stopReading(new MihomoError("UNAVAILABLE"));
    else output += chunk;
  });
  const code = await new Promise<number | null>(resolve => child.once("close", resolve));
  check();
  if (failure) throw failure;
  const sid = /^"[^"\r\n]*","(S-1-(?:[0-9]+-)+[0-9]+)"$/.exec(output.trim())?.[1];
  if (code !== 0 || !sid) fail("UNAVAILABLE");
  return "\\\\.\\pipe\\verge-mihomo-production-" + hash("sha256", sid);
}

export function accepted(status?: number) {
  if (status === 401 || status === 403) fail("DENIED");
  if (status !== 200) fail();
}

export async function jsonBody(response: http.IncomingMessage, limit: number, budget: Budget): Promise<unknown> {
  const declared = response.headers["content-length"];
  if (declared !== undefined && Number(declared) > limit) fail("TOO_LARGE");
  const chunks: Buffer[] = [];
  let size = 0;
  using cancel = addAbortListener(budget.signal, () => { response.destroy(); });
  for await (const chunk of response) {
    budget.check();
    size += chunk.length;
    if (size > limit) fail("TOO_LARGE");
    chunks.push(chunk);
  }
  budget.check();
  if (!response.complete || (declared !== undefined && size !== Number(declared))) fail("UNAVAILABLE");
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) fail();
    throw error;
  }
}

export function reply(request: http.ClientRequest) {
  return new Promise<http.IncomingMessage>((resolve, reject) => {
    request.on("error", reject);
    request.once("response", resolve);
    // 101 会移交连接而非触发 response；不能让已脱离请求的流悬挂到超时后。
    request.once("upgrade", (_response, socket) => {
      socket.destroy();
      reject(new MihomoError("INVALID_RESPONSE"));
    });
    request.end();
  });
}

type Endpoint = "/providers/proxies" | "/proxies" | "/connections" | "/configs" | `/proxies/${string}/delay?${string}`;
type Get = (path: Endpoint, emptyOn?: readonly number[]) => Promise<unknown>;

async function get(socketPath: string, path: Endpoint, budget: Budget, emptyOn?: readonly number[]) {
  budget.check();
  const request = http.request({ socketPath, path, method: "GET", signal: budget.signal, agent: false, maxHeaderSize: 16384 });
  let response: http.IncomingMessage | undefined;
  try {
    response = await reply(request);
    // 响应状态明确允许无正文时返回 undefined，与 JSON 的 null 区分。
    if (response.statusCode !== undefined && emptyOn?.includes(response.statusCode)) return undefined;
    accepted(response.statusCode);
    return await jsonBody(response, 8 * 1024 * 1024, budget);
  } finally {
    response?.destroy();
    request.destroy();
  }
}

export function withPipe<T>(signal: AbortSignal | undefined, run: (read: Get) => Promise<T>, cache?: { path?: string }) {
  return bounded(signal, async budget => {
    const path = cache?.path ?? await servicePipe(budget);
    budget.check();
    if (cache) cache.path = path;
    return run((endpoint, emptyOn) => get(path, endpoint, budget, emptyOn));
  });
}
