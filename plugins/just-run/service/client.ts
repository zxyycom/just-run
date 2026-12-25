import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, lstat, open, readFile, unlink } from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import type { Socket } from "node:net";
import { dirname, join, resolve } from "node:path";
import { buffer as readBuffer } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import receiptSchema from "./receipt.schema.json" with { type: "json" };
import { validator } from "../../schema/index.ts";
import { fingerprint } from "../../../packages/runtime/io/fingerprint.ts";
import { readDocument } from "../../project/config.ts";
import { executionControl, isExecutionOp, readControl, readSelection, validId, type ExecutionControl } from "./host/control.ts";
import { queueVersion, readHold } from "./host/queue.ts";
import type { Resolvers } from "../../inputs/inputs.ts";
import { object, type CallStatus, type Json } from "../../../packages/runtime/core/model.ts";
import { parseJson, parseRequest, requestRoot } from "../../dsl/request.ts";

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

// 本机密钥不发到端口。先向监听者索要本次挑战的证明，再发仅此进程有效的管理凭据。
export async function localCredentials(config: string, state: unknown, url: URL) {
  if (typeof state !== "string" || !state.trim()) throw new Error(config + "：需要 state 路径");
  const dir = dirname(resolve(config));
  const path = join(dir, "admin.key");
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077)))) {
    throw new Error(path + "：本机密钥必须是仅当前用户可访问的普通文件");
  }
  const key = await readFile(path, "utf8");
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error(path + "：本机密钥格式不正确");
  const file = resolve(dir, state);
  const target = process.platform === "win32" ? file.toLowerCase() : file;
  return (instance: string, challenge?: string) => createHmac("sha256", key)
    .update(JSON.stringify([url.origin, target, instance, challenge])).digest("hex");
}

export { validId, type ExecutionControl };

type IdentifierKind = "提交号" | "操作号";

export function checkId(id: string, kind: IdentifierKind = "提交号") {
  if (!validId(id)) throw new Error(kind + "限 1–128 位字母数字、-、_ 或非首位的点");
}

export function checkDigest(digest: string) {
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("文件摘要无效");
}

export function checkAction(action: string) {
  if (typeof action !== "string" || !/^[a-z][a-z0-9-]*$/.test(action)) throw new Error("无效的管理动作名");
}

export type Connection = {
  connect?: string;
  config?: string;
  tokenEnv?: string;
  start?: boolean;
};

// 不看子进程的控制台输出。只在它完成初始化或报告端口竞争后重新验证服务。
export async function launchService(config: string, host?: { entry: string; version: string; name: string; idle: boolean }) {
  const { entry } = host ?? await import("./child.ts");
  // 使用不同的 worker 名，旧版不能悄悄忽略闲退而变成常驻。
  const args = [entry, "--jr-worker", host?.idle ? "service-idle" : "service", resolve(config)];
  if (host) args.push(host.name, host.version);
  const child = spawn(process.execPath, args, {
    cwd: dirname(resolve(config)),
    ...(host && { env: { ...process.env, JR_INVOKED_AS: "global-jr", NODE_OPTIONS: undefined, NODE_PATH: undefined } }),
    windowsHide: true, detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("调度器启动超时，请查询原入口")), 30_000);
      child.once("message", msg => {
        clearTimeout(timeout);
        if (msg === "ready" || msg === "occupied") resolve();
        else reject(new Error(object(msg) && typeof msg.error === "string" ? msg.error : "启动失败"));
      });
      child.once("error", () => {
        clearTimeout(timeout);
        reject(new Error("无法启动调度器进程"));
      });
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error(host ? config + "：全局宿主 " + entry + "@" + host.version + " 启动时退出，请检查 worker 兼容性与配置"
          : "调度器启动时退出，请检查配置与状态"));
      });
    });
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

// 仅显式配置和受信实例可读取本机密钥、传入启动器。独立的请求和查询动作只用 openClient。
export async function connect(options: Connection = {}, settings?: Json) {
  if (options.start && options.config && options.connect === undefined) {
    const { connectInstance, instanceName } = await import("./instances.ts");
    const name = await instanceName(options.config);
    if (name) return connectInstance(name, { start: true, tokenEnv: options.tokenEnv });
  }
  return openClient(options, { settings, launch: options.start ? launchService : undefined });
}

type Request = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  file?: string;
  signal?: AbortSignal;
  onDispatch?: () => void;
};

type JobStatus = CallStatus | "paused";
type ItemIdentity = { taskId?: string; executionId?: string };
type JobItem = Record<string, Json> & ItemIdentity & { id: string; status: JobStatus };
type JobReceipt = Record<string, Json> & { id: string; submissionId?: string; items: JobItem[]; status: JobStatus };
type ExecutionRequest = ExecutionControl
  | { id: string; op?: never; executionIds?: never }
  | { executionIds: string[]; id?: never; op?: never };

function jsonInit(method: string, value?: Json): Request {
  return value === undefined ? { method } : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
  };
}

export function jobPending(status: Json) {
  return status === "queued" || status === "running";
}

// 这里只判断是否需要查询槽位。字段出现在普通数据或被变体覆盖时，不代表可以读取文件。
function mayUseLocalInputs(value: Json): boolean {
  if (Array.isArray(value)) return value.some(mayUseLocalInputs);
  if (!object(value)) return false;
  return Object.keys(value).some(key =>
    key === "$file" || key === "$library" || key === "$eagle" || mayUseLocalInputs(value[key]));
}

export function jobError(id: string, cause: unknown, kind: IdentifierKind = "提交号") {
  if (cause instanceof Error && "id" in cause && cause.id === id) return cause;
  const message = cause instanceof Error ? cause.message : "调度器调用失败";
  const error = Object.assign(new Error(kind + " " + id + "：" + message, { cause }), { id });
  if (object(cause) && typeof cause.statusCode === "number") Object.assign(error, { statusCode: cause.statusCode });
  return error;
}

// 探活和补件不代表作业或控制已发；只有发出 PUT 且未获明确拒绝才是受理不明。
function acceptanceError(kind: IdentifierKind, id: string, cause: unknown, dispatched: boolean) {
  const rejected = !dispatched || (object(cause) && cause.rejected === true);
  const error = jobError(id, cause, kind);
  if (!rejected) error.message += "；受理不明，请重新连接原实例按原号查询，勿重复提交";
  return Object.assign(error, { submission: rejected ? "rejected" : "unknown" });
}

export async function openClient(
  options: Omit<Connection, "start"> & { signal?: AbortSignal },
  operator?: { settings?: Json; launch?: (config: string) => Promise<void> },
) {
  if (options.config !== undefined && options.connect !== undefined) throw new Error("config 与 connect 只能指定一个");
  if (operator?.launch && !options.config) throw new Error("启动需要受信 --config 或 --instance，不能用 --connect");
  const config = operator?.settings ?? (options.config !== undefined ? await readDocument(options.config) : undefined);
  if (config !== undefined && (!object(config) || typeof config.listen !== "string")) {
    throw new Error("调度器配置缺少 listen");
  }
  const { connect: address = "127.0.0.1:7310" } = options;
  const url = endpoint(typeof config?.listen === "string" ? config.listen : address, config !== undefined);
  const auth = object(config?.auth) ? config.auth : undefined;
  const local = operator && options.config && auth?.local === true
    ? await localCredentials(options.config, config?.state, url) : undefined;
  let token = tokenFrom(options.tokenEnv);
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
    if ((instance && instance !== health.instance) || (local && !health.admin &&
        (!options.tokenEnv || options.tokenEnv === auth?.adminTokenEnv))) {
      throw protocolError(response, url.origin + "：实例身份或管理权限不匹配");
    }
    instance ??= health.instance;
    return { service: health.service, version: health.version, instance, admin: health.admin,
      ...(health.executionControl === executionControl && { executionControl }),
      ...(health.queueVersion === queueVersion && { queueVersion }),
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
          if (request.file !== undefined) void pipeline(createReadStream(request.file), req).catch(reject);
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
  // 只有未发送凭据的探活明确拒连，才允许竞争启动权。超时、身份和协议错误原样返回。
  async function probe() {
    try {
      return await healthData(await send("/health"));
    } catch (error) {
      if (!object(error) || error.refused !== true) throw error;
    }
  }

  async function startOrReuse(config: string, launch: (config: string) => Promise<void>) {
    // 显式旧配置沿用普通/管理令牌的启动约定。受限上报令牌不能取得启动权。
    const authorized = token
      ? token === tokenFrom(auth?.adminTokenEnv) || (!local && token === tokenFrom(auth?.tokenEnv))
      : !auth || local !== undefined;
    if (!authorized) throw new Error("启动授权不匹配，请核对本机实例凭据或管理员 --token-env");
    const { lockStore } = await import("../../../packages/runtime/io/file-lock.ts");
    const until = performance.now() + 30_000;
    const lock = resolve(config) + ".start";
    for (;;) {
      options.signal?.throwIfAborted();
      const guard = await lockStore(lock).catch((error: unknown) => {
        if (!object(error) || !object(error.cause) || error.cause.code !== "EADDRINUSE") throw error;
      });
      try {
        // 锁内重查，也允许其他首调者直接复用已经就绪的进程。
        const live = await probe();
        if (live) return live;
        if (performance.now() >= until) throw new Error(config + "：等待启动超时，请查询原入口");
        if (guard) {
          options.signal?.throwIfAborted();
          await launch(config);
          return await healthData(await send("/health"));
        }
      } finally {
        await guard?.unlock();
      }
      await delay(75, undefined, { signal: options.signal });
    }
  }
  const health = operator?.launch && options.config
    ? await probe() ?? await startOrReuse(options.config, operator.launch)
    : await healthData(await send("/health"));
  const supportsExecutions = health.executionControl === executionControl;

  function job(id: string) {
    checkId(id);
    return "/jobs/" + id;
  }

  async function upload(digest: string, path: string, signal?: AbortSignal) {
    checkDigest(digest);
    const route = "/blobs/" + digest;
    const probe = await send(route, { method: "HEAD", signal });
    probe.resume();
    if (probe.statusCode === 200) return;
    if (probe.statusCode !== 404) throw new Error("检查文件失败：HTTP " + probe.statusCode);
    const saved = await json(await send(route, { method: "PUT", file: path, signal }));
    if (!object(saved) || saved.sha256 !== digest) throw new Error("上传后摘要不符");
  }

  async function download(digest: string, path: string) {
    checkDigest(digest);
    const res = await send("/blobs/" + digest);
    if (res.statusCode !== 200) await json(res);
    // 在同一目录校验后再发布；link 的目标若已存在会失败，不会覆盖已有文件。
    const temp = path + "." + randomUUID() + ".part";
    const output = await open(temp, "wx", 0o600);
    try {
      const saved = await fingerprint(res, output).finally(() => output.close());
      if (saved.sha256 !== digest) throw new Error("下载内容摘要不符");
      await link(temp, path);
      return { ...saved, path };
    } finally {
      await unlink(temp);
    }
  }

  function requireExecutions() {
    if (!supportsExecutions) throw new Error("该服务不支持执行控制，请核对原服务的 executionControl 能力");
  }

  // 同一份逐项结果用于查单和跨提交选择。旧 v1 可缺少执行身份，不替它补造。
  function checkItems(response: http.IncomingMessage, items: Json[], selected?: ExecutionRequest) {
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
      if (token && typeof item.error === "string") item.error = diagnostic(item.error);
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

  async function executionReceipt(response: http.IncomingMessage, expected: ExecutionRequest) {
    const value = await json(response);
    const valid = validator(receiptSchema.properties.items, "执行回执");
    if (response.statusCode !== 200 || !object(value) || !Array.isArray(value.items) || !valid?.(value.items)) {
      throw protocolError(response, "执行回执不完整");
    }
    if (value.id !== expected.id || (expected.id === undefined ? "op" in value : !isExecutionOp(value.op))
        || (expected.op !== undefined && value.op !== expected.op)) {
      throw protocolError(response, "执行回执与操作号或动作不符");
    }
    checkItems(response, value.items, expected);
    return value;
  }

  async function submit(
    mode: "regular" | "held", id: string, value: Json, inputBase?: string, resolvers?: Resolvers, signal?: AbortSignal,
  ) {
    const held = mode === "held";
    const path = job(id) + (held ? "/held" : "");
    let dispatched = false;
    try {
      value = requestRoot(value);
      if (inputBase !== undefined || mayUseLocalInputs(value)) {
        const response = await send("/slots", { headers: { "X-Just-Run-Slots": "opaque" }, signal });
        const slots = await json(response);
        const { prepareInputs, InvalidSlots } = await import("../../inputs/inputs.ts");
        const signals = [options.signal, signal, resolvers?.signal].filter((s): s is AbortSignal => s !== undefined);
        const stop = signals.length ? AbortSignal.any(signals) : undefined;
        // send 已监听连接级取消。只在本次调用有独立取消范围时隔离上传，否则保留并发去重。
        const put = signal || resolvers?.signal ? (digest: string, file: string) => upload(digest, file, stop) : upload;
        value = await prepareInputs(value, slots, put, inputBase, { ...resolvers, signal: stop }).catch(error => {
          throw error instanceof InvalidSlots ? protocolError(response, error.message) : error;
        });
      }
      const reply = await send(path, {
        ...jsonInit("PUT", value), signal, onDispatch() { dispatched = true; },
      });
      const result = await receipt(id, reply);
      // 已激活的原单重放仍带 activation。用提交方式核对，不能只看当前运行状态。
      if (("activation" in result) !== held) throw protocolError(reply, "回执与原提交方式不符");
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      options.signal?.throwIfAborted();
      throw acceptanceError("提交号", id, error, dispatched);
    }
  }

  async function query(id: string, signal?: AbortSignal) {
    return receipt(id, await send(job(id), { signal }));
  }
  return {
    health, submit: submit.bind(null, "regular"), submitHeld: submit.bind(null, "held"), query, upload, download,
    list: (offset = 0, limit = 50) => request("/jobs?offset=" + offset + "&limit=" + limit),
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
      const stop = signal && options.signal ? AbortSignal.any([signal, options.signal]) : signal ?? options.signal;
      for (;;) {
        const value = await query(id, signal);
        checkIdentity(value);
        if (!jobPending(value.status)) return value;
        checkPending?.(value);
        await delay(250, undefined, { signal: stop });
      }
    },
    control(id: string, op: "pause" | "resume" | "stop" | "rerun" | "cleanup", item?: string) {
      return request(job(id) + "/" + op, "POST", item === undefined ? {} : { item });
    },
    async controlExecutions(input: ExecutionControl) {
      const command = readControl(input);
      const { id, op, executionIds } = command;
      let dispatched = false;
      try {
        requireExecutions();
        const reply = await send("/controls/" + id, {
          ...jsonInit("PUT", { op, executionIds }), onDispatch() { dispatched = true; },
        });
        return await executionReceipt(reply, command);
      } catch (cause) {
        throw acceptanceError("操作号", id, cause, dispatched);
      }
    },
    async queryControl(id: string) {
      checkId(id, "操作号");
      requireExecutions();
      return executionReceipt(await send("/controls/" + id), { id });
    },
    async queryExecutions(executionIds: string[]) {
      const selection = { executionIds: readSelection(executionIds) };
      requireExecutions();
      return executionReceipt(await send("/executions/query", jsonInit("POST", selection)), selection);
    },
    async manage(action: string, input: Json = {}) {
      checkAction(action);
      const path = "/manage/" + action;
      // 只核对调用者选择的语义。自动补版本会改变旧激活意向的查重内容和可移动范围。
      if ((action === "activate" || action === "reorder") && object(input)) {
        if ("hold" in input) requireExecutions();
        if ("queueVersion" in input && input.queueVersion !== queueVersion) throw new Error("不支持的 queueVersion");
        if (("queueVersion" in input || "hold" in input) && health.queueVersion !== queueVersion) {
          throw new Error("请核对原服务的 queueVersion，需要版本 " + queueVersion);
        }
      }
      if (action !== "activate") return request(path, "POST", input);

      if (!object(input) || typeof input.batchId !== "string") throw new Error("激活需要 batchId");
      const { batchId, submissionId } = input;
      const hold = "hold" in input ? readHold(input.hold) : undefined;
      const reply = await send(path, jsonInit("POST", input));
      const result = await receipt(batchId, reply);
      if (!object(result.activation) || result.activation.status !== "active" || result.submissionId !== submissionId) {
        throw protocolError(reply, "激活回执状态或接管身份不符");
      }
      const applied = result.activation.hold;
      const scope = object(applied) ? { executionIds: applied.executionIds, until: applied.until } : undefined;
      if (!isDeepStrictEqual(scope, hold)) {
        throw protocolError(reply, "激活回执与指定等待不符");
      }
      return result;
    },
    shutdown: () => request("/shutdown", "POST"),
  };
}
