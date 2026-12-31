import { randomUUID } from "node:crypto";
import * as http from "node:http";
import * as https from "node:https";
import type { Socket } from "node:net";
import { buffer as readBuffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import receiptSchema from "./receipt.schema.json" with { type: "json" };
import { validator } from "@just-run/schema";
import { parseJson, parseRequest } from "@just-run/dsl/document";
import { inspectTasks, requestRoot } from "@just-run/dsl/tasks";
import { batchEvents, executionControl, queueVersion, validId } from "./protocol.ts";
import type { CallStatus } from "@just-run/contracts";
import { InvalidSlots, mayUseLocalInputs, readSlots, visitLocalInputs } from "@just-run/contracts/local-inputs";
import { object, type Json } from "@just-run/contracts/values";

export function endpoint(address: string, listen = false): URL {
  const invalid = () => new Error("请指定回环地址和端口，远程连接必须使用 HTTPS");
  if (typeof address !== "string" || !address || /[\s\\@?#]/.test(address)) throw invalid();
  let url: URL;
  try {
    url = new URL(address.includes("://") ? address : "http://" + address);
  } catch {
    throw invalid();
  }
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  if (url.pathname !== "/" || url.port === "0") throw invalid();
  if (url.protocol === "https:" && !listen) return url;
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname)) throw invalid();
  return url;
}

export function tokenFrom(name: unknown) {
  if (name === undefined) return;
  if (typeof name !== "string" || !/^[A-Za-z_]\w*$/.test(name)) throw new Error("授权需要环境变量名");
  const value = process.env[name];
  if (!value || !/^[!-~]+$/.test(value)) throw new Error("授权环境变量未设置或值无效：" + name);
  return value;
}

type IdentifierKind = "提交号" | "操作号";

export function checkId(id: string, kind: IdentifierKind = "提交号") {
  if (!validId(id)) throw new Error(kind + "限 1–128 位字母数字、-、_ 或非首位的点");
}

type Request = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  stream?: (request: http.ClientRequest) => Promise<void>;
  signal?: AbortSignal;
  onDispatch?: () => void;
};

type JobStatus = CallStatus | "paused";
type ItemIdentity = { taskId?: string; executionId?: string };
type JobItem = Record<string, Json> & ItemIdentity & { id: string; status: JobStatus };
type JobReceipt = Record<string, Json> & { id: string; submissionId?: string; items: JobItem[]; status: JobStatus };

export function jsonInit(method: string, value?: Json): Request {
  return value === undefined ? { method } : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
  };
}

export function jobPending(status: Json) {
  return status === "queued" || status === "running";
}

export function jobError(id: string, cause: unknown, kind: IdentifierKind = "提交号") {
  if (cause instanceof Error && "id" in cause && cause.id === id) return cause;
  const message = cause instanceof Error ? cause.message : "调度器调用失败";
  const error = Object.assign(new Error(kind + " " + id + "：" + message, { cause }), { id });
  if (object(cause) && typeof cause.statusCode === "number") Object.assign(error, { statusCode: cause.statusCode });
  return error;
}

// 探活和补件不代表作业或控制已发；只有发出 PUT 且未获明确拒绝才是受理不明。
export function acceptanceError(kind: IdentifierKind, id: string, cause: unknown, dispatched: boolean) {
  const rejected = !dispatched || (object(cause) && cause.rejected === true);
  const error = jobError(id, cause, kind);
  if (!rejected) error.message += "；受理不明，请重新连接原实例按原号查询，勿重复提交";
  return Object.assign(error, { submission: rejected ? "rejected" : "unknown" });
}

// 调用方先选定地址和授权；此处只在同一连接上探活、核对身份和发送。
export function createChannel(url: URL, options: {
  token?: string;
  signal?: AbortSignal;
  local?: (instance: string, challenge?: string) => string;
  requireAdmin?: boolean;
}) {
  const { local } = options;
  let { token } = options;
  if (url.protocol === "https:" && !token) throw new Error("远程连接必须指定 --token-env");
  let instance: string | undefined;
  let pinnedHeaders = false;

  // 非成功响应和成功回执中的业务错误都有可能回显 Authorization。
  function diagnostic(message: string) {
    return token && message.includes(token) ? "调度器请求失败，响应含凭据已隐藏" : message;
  }

  function protocolError(res: http.IncomingMessage, message: string) {
    return Object.assign(new Error("HTTP " + res.statusCode + "：" + diagnostic(message)), { statusCode: res.statusCode });
  }

  async function json(res: http.IncomingMessage, mode: "challenge" | "health" | "response" = "response"): Promise<Json> {
    // 兼容旧入口未声明媒体类型的响应；显式的冲突声明不能作为发出凭据的依据。
    const types = res.headersDistinct["content-type"];
    if (res.headers["content-encoding"] !== undefined ||
        (types && (types.length !== 1 || types[0].split(";")[0].trim().toLowerCase() !== "application/json"))) {
      res.destroy();
      throw protocolError(res, "调度器响应需要未压缩的 application/json");
    }
    let data: Json;
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(await readBuffer(res));
      // 作业结果可以超过请求文档上限，但不能用重复键覆盖原提交号或错误状态。
      data = mode === "response" ? parseJson(text) : parseRequest(text, "json");
    } catch {
      throw protocolError(res, "调度器未返回有效 JSON");
    }
    if (mode === "challenge" && res.statusCode === 401 && object(data) && typeof data.error === "string") return null;
    if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
      if (!object(data) || typeof data.error !== "string") throw protocolError(res, "调度器错误响应不完整");
      const rejected = (res.statusCode !== undefined && res.statusCode >= 400 && res.statusCode < 500)
        || (res.statusCode === 503 && data.reconnect === true);
      throw Object.assign(protocolError(res, data.error), { rejected });
    }
    if (mode === "challenge") throw protocolError(res, "端口未要求认证，拒绝发送凭据");
    return data;
  }

  async function healthData(response: http.IncomingMessage) {
    const health = await json(response, "health");
    if (response.statusCode !== 200 || !object(health) || health.service !== "just-run" || health.version !== 1 ||
        !validId(health.instance) || typeof health.admin !== "boolean") {
      throw protocolError(response, "入口不是兼容的 Just Run 调度器");
    }
    if ((instance && instance !== health.instance) || (options.requireAdmin && !health.admin)) {
      throw protocolError(response, url.origin + "：实例身份或管理权限不匹配");
    }
    instance ??= health.instance;
    return { service: health.service, version: health.version, instance, admin: health.admin,
      ...(health.executionControl === executionControl && { executionControl }),
      ...(health.queueVersion === queueVersion && { queueVersion }),
      ...(health.batchEvents === batchEvents && { batchEvents }),
      ...(local && health.admin && object(health.host) && { host: health.host }),
      ...(health.admin && object(health.idle) && { idle: health.idle }) };
  }

  // 每个操作独占一条连接。换端口持有者或连接被关闭时，不能把凭据和正文交给新套接字。
  const transport = url.protocol === "https:" ? https : http;
  async function send(path: string, init: Request = {}) {
    const timeout = AbortSignal.timeout(path.startsWith("/blobs/") ? 600_000 : 15_000);
    const signals = [timeout];
    if (options.signal) signals.push(options.signal);
    if (init.signal) signals.push(init.signal);
    const signal = AbortSignal.any(signals);
    signal.throwIfAborted();
    const agent = new transport.Agent({ keepAlive: true, maxSockets: 1 });
    let socket: Socket | undefined;
    async function exchange(route: string, request: Request, credential?: string) {
      const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const req = transport.request(url.origin + route, {
          method: request.method, headers: request.headers, agent, signal,
        }, resolve);
        req.once("error", reject);
        req.once("socket", (current: Socket) => {
          if (socket && socket !== current) return req.destroy(new Error("连接已更换"));
          socket = current;
          if (req.destroyed) return;
          if (instance) req.setHeader("X-Just-Run-Instance", instance);
          if (credential) req.setHeader("Authorization", "Bearer " + credential);
          request.onDispatch?.();
          if (request.stream) void request.stream(req).catch(reject);
          else req.end(request.body);
        });
      }).catch((cause: unknown) => {
        options.signal?.throwIfAborted();
        init.signal?.throwIfAborted();
        if (timeout.aborted) throw new Error(url.origin + "：请求超时，请查询原入口");
        const refused = route === "/health" && !credential && object(cause) && cause.code === "ECONNREFUSED";
        throw Object.assign(new Error(url.origin + (refused ? "：连接被拒绝，请重新连接原实例" : "：连接失败或响应不明，请查询原入口")),
          { refused });
      });
      if (res.headers["x-just-run"] !== "1") {
        throw protocolError(res, url.origin + "：端口冲突或不兼容的 Just Run 服务");
      }
      const actual = res.headers["x-just-run-instance"];
      if (actual === undefined ? pinnedHeaders : !validId(actual) || (instance && actual !== instance)) {
        throw protocolError(res, url.origin + "：服务实例身份不匹配，请核对原服务");
      }
      // 首个实例头也可能出现在鉴权后的探活响应，必须与正文及后续响应一致。
      if (typeof actual === "string") {
        instance = actual;
        pinnedHeaders = true;
      }
      return res;
    }
    try {
      const challenge = local && randomUUID();
      let res = await exchange("/health", challenge ? { headers: { "X-Just-Run-Challenge": challenge } } : {});
      if (local) {
        if (!instance || res.headers["x-just-run-proof"] !== local(instance, challenge)) {
          throw protocolError(res, url.origin + "：本机实例身份或状态目录不匹配");
        }
        token ??= local(instance);
      }
      // 旧 v1 没有实例头，必须在这条连接上读完并核对鉴权后的探活正文。
      const checkHealth = !token || !pinnedHeaders;
      if (token) {
        await json(res, "challenge");
        if (path === "/health" || checkHealth) res = await exchange("/health", {}, token);
      }
      if (path !== "/health") {
        if (checkHealth) await healthData(res);
        res = await exchange(path, init, token);
      }
      res.once("close", () => agent.destroy());
      return res;
    } catch (error) {
      agent.destroy();
      throw error;
    }
  }

  async function request(path: string, method = "GET", value?: Json) {
    return json(await send(path, jsonInit(method, value)));
  }

  async function health() {
    return healthData(await send("/health"));
  }

  return { health, send, request, json, protocolError, diagnostic, signal: options.signal };
}

type Channel = ReturnType<typeof createChannel>;

// 按值提交只检查槽位。保留查槽前固定的完整请求和引用根，不解释调度或读取附件。
function checkInputs(request: ReturnType<typeof requestRoot>, slots: Json) {
  const registry = readSlots(slots);
  visitLocalInputs(inspectTasks(request, registry), registry, ({ location }) => {
    throw new Error(location + "：本地输入需要 --inputs 授权和基准目录");
  });
  return request;
}

export function jobRequests(channel: Channel, health: Awaited<ReturnType<Channel["health"]>>) {
  const { send, json, protocolError, diagnostic } = channel;
  const supportsExecutions = health.executionControl === executionControl;

  function job(id: string) {
    checkId(id);
    return "/jobs/" + id;
  }

  // 同一份逐项结果用于查单和跨提交选择。旧 v1 可缺少执行身份，不替它补造。
  function checkItems(response: http.IncomingMessage, items: Json[], selected?: { executionIds?: string[]; op?: string }) {
    const ids = selected?.executionIds;
    if (ids && items.length !== ids.length) throw protocolError(response, "执行回执与所选目标数量不符");
    const originals = selected?.op === "rerun" ? new Set(ids) : undefined;
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (!object(item) || (selected && (!validId(item.batchId) || !validId(item.submissionId)))) {
        throw protocolError(response, "执行回执缺少原提交身份");
      }
      if (selected || supportsExecutions || "executionId" in item) {
        if (!validId(item.taskId) || !validId(item.executionId) || seen.has(item.executionId)) {
          throw protocolError(response, "回执中的任务或执行身份无效");
        }
        if (ids && (originals ? originals.has(item.executionId) : item.executionId !== ids[index])) {
          throw protocolError(response, "执行回执与所选目标不符");
        }
        seen.add(item.executionId);
      }
      if (typeof item.error === "string") item.error = diagnostic(item.error);
    }
  }

  // 提交回执也必须在进入等待前核对，不能用下一次成功的查询掩盖错号或缺项。
  async function receipt(id: string, response: http.IncomingMessage) {
    const value = await json(response);
    const valid = validator(receiptSchema, "批次回执");
    if (response.statusCode !== 200 || !object(value) || value.id !== id || !Array.isArray(value.items)
        || (supportsExecutions && !validId(value.submissionId)) || !valid?.(value)) {
      throw protocolError(response, "调度器返回的回执不完整或提交号不符");
    }
    checkItems(response, value.items);
    return value as JobReceipt;
  }

  async function submit(
    mode: "regular" | "held", id: string, value: Json, signal: AbortSignal | undefined,
    prepare: (request: ReturnType<typeof requestRoot>, slots: Json, response: http.IncomingMessage) => Promise<Json> | Json = checkInputs,
    requireSlots = false,
  ) {
    const held = mode === "held";
    const path = job(id) + (held ? "/held" : "");
    let dispatched = false;
    try {
      const root = requestRoot(value);
      let body: Json = root;
      if (requireSlots || mayUseLocalInputs(root)) {
        const response = await send("/slots", { headers: { "X-Just-Run-Slots": "opaque" }, signal });
        const slots = await json(response);
        try {
          body = await prepare(root, slots, response);
        } catch (error) {
          throw error instanceof InvalidSlots ? protocolError(response, error.message) : error;
        }
      }
      const reply = await send(path, {
        ...jsonInit("PUT", body), signal, onDispatch() { dispatched = true; },
      });
      const result = await receipt(id, reply);
      // 已激活的原单重放仍带 activation。用提交方式核对，不能只看当前运行状态。
      if (("activation" in result) !== held) throw protocolError(reply, "回执与原提交方式不符");
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      channel.signal?.throwIfAborted();
      throw acceptanceError("提交号", id, error, dispatched);
    }
  }

  async function query(id: string, signal?: AbortSignal) {
    return receipt(id, await send(job(id), { signal }));
  }
  return {
    job, receipt, checkItems, supportsExecutions, submit, query,
    async wait(target: string | JobReceipt, signal?: AbortSignal, checkPending?: (value: JobReceipt) => void) {
      const id = typeof target === "string" ? target : target.id;
      let submissionId: string | undefined;
      const identities = new Map<string, ItemIdentity>();
      // 项名只在原单内唯一；只保存身份，不保留逐轮返回的结果或进度。
      function checkIdentity(receipt: JobReceipt) {
        if (submissionId !== undefined && receipt.submissionId !== submissionId) {
          throw new Error("提交号 " + id + " 的接管身份已变化，请核对原服务");
        }
        submissionId ??= receipt.submissionId;
        if (!identities.size) {
          for (const { id, taskId, executionId } of receipt.items) {
            if (executionId !== undefined) identities.set(id, { taskId, executionId });
          }
          return;
        }
        if (receipt.items.length !== identities.size || receipt.items.some(item => {
          const expected = identities.get(item.id);
          return !expected || expected.taskId !== item.taskId || expected.executionId !== item.executionId;
        })) throw new Error("提交号 " + id + " 的任务或执行身份已变化，请核对原服务");
      }
      if (typeof target !== "string") checkIdentity(target);
      const stop = signal && channel.signal ? AbortSignal.any([signal, channel.signal]) : signal ?? channel.signal;
      for (;;) {
        const value = await query(id, signal);
        checkIdentity(value);
        if (!jobPending(value.status)) return value;
        checkPending?.(value);
        await delay(250, undefined, { signal: stop });
      }
    },
  };
}
