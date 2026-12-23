import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import * as v from "valibot";

const listener = v.object({
  addr: v.string(),
  pid: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  started: v.union([
    v.pipe(v.string(), v.nonEmpty()),
    v.pipe(v.number(), v.finite(), v.minValue(1)),
  ]),
});
const identity = v.object({ name: v.literal("magpie") });
const catalog = v.object({
  data: v.array(v.object({ id: v.pipe(v.string(), v.nonEmpty()) })),
});

export const refreshHint = "请检查本机 Magpie 后执行 jr-magpie refresh";
export type Gateway = { port: number; instance: string };
export type ActionContext = { signal?: AbortSignal };

export function timedSignal(parent?: AbortSignal, milliseconds = 10_000) {
  const timeout = AbortSignal.timeout(milliseconds);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export function checkActive(signal: AbortSignal, stage: string) {
  // 不直接抛出调用方提供的 signal.reason。
  if (signal.aborted) {
    throw new DOMException("Magpie " + stage + "：已取消或超时", "AbortError");
  }
}

export async function readGateway(signal: AbortSignal): Promise<Gateway> {
  checkActive(signal, "读取实例");
  const file = process.env.JR_MAGPIE_GATEWAY || join(homedir(), ".config", "magpie", "gateway.json");
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, { encoding: "utf8", signal }));
  } catch {
    checkActive(signal, "读取实例");
    throw new Error("Magpie：无法读取或解析本机 gateway.json；" + refreshHint);
  }

  const result = v.safeParse(listener, raw);
  if (!result.success) {
    throw new Error("Magpie：gateway.json 的 addr、pid 或 started 无效；" + refreshHint);
  }
  const { addr, pid, started } = result.output;
  // 通配监听也仅提取端口，绝不采用文件提供的主机名。
  const match = /^(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1?\]):(\d{1,5})$/.exec(addr);
  const port = match ? Number(match[1]) : 0;
  if (port < 1 || port > 65535) {
    throw new Error("Magpie：gateway.json 的监听地址或端口无效；" + refreshHint);
  }
  const instance = createHash("sha256").update(JSON.stringify([port, pid, started])).digest("hex");
  return { port, instance };
}

export class ConnectionRefused extends Error {}

type Query = "/api/hello" | "/v1/magpie/accounts" | "/v1/models";
type Post = {
  path: string;
  headers: Record<string, string>;
  body: string;
};

function transportError(error: unknown, stage: string) {
  const cause = error instanceof TypeError ? error.cause : undefined;
  const prefix = "Magpie " + stage + "：";
  if (cause && typeof cause === "object" && "code" in cause) {
    if (cause.code === "ECONNREFUSED" && "syscall" in cause && cause.syscall === "connect") {
      return new ConnectionRefused(prefix + "连接被拒；" + refreshHint);
    }
    if (cause.code === "ECONNRESET") {
      return new Error(prefix + "连接中断 (reset)");
    }
  }
  return new Error(prefix + "连接失败");
}

async function readResponse(response: Response, stage: string, signal: AbortSignal): Promise<unknown> {
  if (!response.ok || signal.aborted) {
    // 不读取或回显错误正文，也不让未消费的流持续占用连接。
    await response.body?.cancel().catch(() => {});
    checkActive(signal, stage);
    throw new Error("Magpie " + stage + "：HTTP " + response.status + "；" + refreshHint);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    checkActive(signal, stage);
    throw new Error("Magpie " + stage + "：响应中断或不是 JSON");
  }
  checkActive(signal, stage);
  return data;
}

export async function requestLocal(port: number, request: Query | Post, signal: AbortSignal) {
  const post = typeof request !== "string";
  const path = post ? "/v1/magpie/native/" + request.path : request;
  const stage = post ? "原生请求" : path;
  const init: RequestInit = { signal, redirect: "error" };
  if (path !== "/api/hello") {
    init.headers = {
      ...(post ? request.headers : {}),
      Authorization: "Bearer jr-magpie",
    };
  }
  if (post) {
    init.method = "POST";
    init.body = request.body;
  }

  checkActive(signal, stage);
  let response: Response;
  try {
    response = await fetch("http://127.0.0.1:" + port + path, init);
  } catch (error) {
    checkActive(signal, stage);
    throw transportError(error, stage);
  }
  return readResponse(response, stage, signal);
}

export async function verifyIdentity(port: number, signal: AbortSignal) {
  const hello = await requestLocal(port, "/api/hello", signal);
  if (!v.is(identity, hello)) {
    throw new Error("本机服务不是 Magpie");
  }
}

export async function status(_input?: unknown, context?: ActionContext) {
  const signal = timedSignal(context?.signal);
  const { port } = await readGateway(signal);
  await verifyIdentity(port, signal);
  return { port, name: "magpie" };
}

export async function models(_input?: unknown, context?: ActionContext) {
  const signal = timedSignal(context?.signal);
  const { port } = await readGateway(signal);
  await verifyIdentity(port, signal);
  const result = v.safeParse(catalog, await requestLocal(port, "/v1/models", signal));
  if (!result.success) {
    throw new Error("Magpie：模型目录响应格式错误");
  }
  return { port, models: result.output.data };
}
