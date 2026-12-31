import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, lstat, open, readFile, unlink } from "node:fs/promises";
import type * as http from "node:http";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import receiptSchema from "@just-run/remote/receipt.schema.json" with { type: "json" };
import { validator } from "@just-run/schema";
import { readDocument } from "@just-run/dsl/document";
import { isExecutionOp, readControl, readSelection, type ExecutionControl } from "./host/control.ts";
import { readHold } from "./host/queue.ts";
import { batchEvents, queueVersion, validId } from "@just-run/remote/protocol";
import { checkEventQuery, eventSequence, validEventRange, type BatchEventQuery } from "./host/batch-events.ts";
import { acceptanceError, checkId, createChannel, endpoint, jobRequests, jsonInit, tokenFrom } from "@just-run/remote/channel";
import type { Resolvers } from "@just-run/inputs";
import { object, type Json } from "@just-run/contracts/values";

export { validId } from "@just-run/remote/protocol";
export type { BatchEvent, BatchEventQuery } from "./host/batch-events.ts";
export { checkId, endpoint, jobError, jobPending, tokenFrom } from "@just-run/remote/channel";
export type { ExecutionControl };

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

export function checkDigest(digest: string) {
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("文件摘要无效");
}

export function checkAction(action: string) {
  if (typeof action !== "string" || !/^[a-z][a-z0-9-]*$/.test(action)) throw new Error("无效的管理动作名");
}

export type ActionTarget = {
  connect?: string;
  config?: string;
  tokenEnv?: string;
};
export type Connection = ActionTarget & { start?: boolean };

// 动作只连接已有服务。不把业务输入当成启动选项，也不授予本机管理权限。
export function openActionClient({ config, connect, tokenEnv }: ActionTarget, signal?: AbortSignal) {
  return openClient({ config, connect, tokenEnv, signal });
}

export type Subscription = ActionTarget & { name: string; actions: string[]; objects: string[]; when: Json; request: Json };
export type EventReport = ActionTarget & { source: string; object: string; sequence: number };

export async function subscribe(input: Subscription, signal: AbortSignal) {
  const { name, actions, objects, when, request } = input;
  const client = await openActionClient(input, signal);
  await client.manage("subscribe", { name, actions, objects, when, request });
  return { id: name };
}

export async function unsubscribe(input: ActionTarget & { name: string }, signal: AbortSignal) {
  const { name } = input;
  const client = await openActionClient(input, signal);
  await client.manage("unsubscribe", { name });
  return { id: name };
}

export async function observe(input: EventReport, value: Json, signal: AbortSignal) {
  const { source, object, sequence } = input;
  const client = await openActionClient(input, signal);
  await client.manage("observe", { source, object, sequence, value });
  return { accepted: true };
}

export async function emit(input: EventReport, signal: AbortSignal) {
  const { source, object, sequence } = input;
  const client = await openActionClient(input, signal);
  await client.manage("event", { source, object, sequence });
  return { accepted: true };
}

// 不看子进程的控制台输出。只在它完成初始化或报告端口竞争后重新验证服务。
export async function launchService(config: string, host?: { entry: string; version: string; name: string; idle: boolean }) {
  const { entry } = host ?? await import("./child.ts");
  // 使用不同的 worker 名，旧版不能悄悄忽略闲退而变成常驻。
  const args = [entry, "--jr-worker", host?.idle ? "service-idle" : "service", resolve(config)];
  if (host) args.push(host.name, host.version);
  else {
    // 源码及 Node 安装包的独立 worker 没有启动清单，只继承本次显式配置的宿主。
    const version = (await import("@just-run/sources/release")).currentRuntime();
    if (version) args.push("--jr-runtime", version);
  }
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

type ExecutionRequest = ExecutionControl
  | { id: string; op?: never; executionIds?: never }
  | { executionIds: string[]; id?: never; op?: never };

export async function openClient(
  options: ActionTarget & { signal?: AbortSignal },
  operator?: { settings?: Json; launch?: (config: string) => Promise<void> },
) {
  if (options.config !== undefined && options.connect !== undefined) throw new Error("config 与 connect 只能指定一个");
  if (operator?.launch && !options.config) throw new Error("启动需要受信 --config 或 --instance，不能用 --connect");
  options.signal?.throwIfAborted();
  const config = operator?.settings ?? (options.config !== undefined ? await readDocument(options.config) : undefined);
  if (config !== undefined && (!object(config) || typeof config.listen !== "string")) {
    throw new Error("调度器配置缺少 listen");
  }
  const { connect: address = "127.0.0.1:7310" } = options;
  const url = endpoint(typeof config?.listen === "string" ? config.listen : address, config !== undefined);
  const auth = object(config?.auth) ? config.auth : undefined;
  const local = operator && options.config && auth?.local === true
    ? await localCredentials(options.config, config?.state, url) : undefined;
  const token = tokenFrom(options.tokenEnv);
  const channel = createChannel(url, {
    token, signal: options.signal, local,
    requireAdmin: !!local && (!options.tokenEnv || options.tokenEnv === auth?.adminTokenEnv),
  });
  const { send, json, request, protocolError } = channel;

  // 只有未发送凭据的探活明确拒连，才允许竞争启动权。超时、身份和协议错误原样返回。
  async function probe() {
    try {
      return await channel.health();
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
    const { isLockConflict, lockStore } = await import("@just-run/paths/lock");
    const until = performance.now() + 30_000;
    const lock = resolve(config) + ".start";
    for (;;) {
      options.signal?.throwIfAborted();
      const guard = await lockStore(lock).catch((error: unknown) => {
        if (!isLockConflict(error)) throw error;
      });
      try {
        // 锁内重查，也允许其他首调者直接复用已经就绪的进程。
        const live = await probe();
        if (live) return live;
        if (performance.now() >= until) throw new Error(config + "：等待启动超时，请查询原入口");
        if (guard) {
          options.signal?.throwIfAborted();
          await launch(config);
          return await channel.health();
        }
      } finally {
        await guard?.unlock();
      }
      await delay(75, undefined, { signal: options.signal });
    }
  }
  const health = operator?.launch && options.config
    ? await probe() ?? await startOrReuse(options.config, operator.launch)
    : await channel.health();
  const { job, receipt, checkItems, supportsExecutions, submit: post, query, wait } = jobRequests(channel, health);
  const supportsBatchEvents = health.batchEvents === batchEvents;

  function requireBatchEvents() {
    if (!supportsBatchEvents) throw Object.assign(new Error("该服务不支持批次事件续读，请核对 batchEvents 能力"), {
      code: "UNSUPPORTED_BATCH_EVENTS",
    });
  }

  async function batchEventTail() {
    requireBatchEvents();
    const response = await send("/batch-events");
    const value = await json(response);
    if (response.statusCode !== 200 || !object(value) || Object.keys(value).length !== 1
      || typeof value.cursor !== "string" || eventSequence(value.cursor) === undefined) {
      throw protocolError(response, "批次事件尾位置无效");
    }
    return { cursor: value.cursor };
  }

  async function readEvents(input: BatchEventQuery) {
    const { after, until, limit } = checkEventQuery(input);
    requireBatchEvents();
    const params = new URLSearchParams({ after, limit: String(limit) });
    if (until !== undefined) params.set("until", until);
    const response = await send("/batch-events?" + params);
    const value = await json(response);
    const bound = object(value) ? value.until : undefined;
    const end = eventSequence(bound);
    if (response.statusCode !== 200 || end === undefined || typeof bound !== "string" || (until !== undefined && bound !== until)
      || !validEventRange(value) || value.after !== after || Object.keys(value).length !== 4
      || value.items.length !== Math.min(limit, end - eventSequence(after)!)
      || (eventSequence(value.cursor) === end && value.cursor !== bound)) {
      throw protocolError(response, "批次事件页不连续或与请求的范围不符");
    }
    return { after, cursor: value.cursor, until: bound, items: value.items };
  }

  async function list(offset = 0, limit = 50, at?: string) {
    const path = "/jobs?offset=" + offset + "&limit=" + limit;
    if (at === undefined) return channel.request(path);
    requireBatchEvents();
    if (eventSequence(at) === undefined) throw new Error("at 需要批次事件游标");
    const response = await send(path + "&at=" + at);
    const value = await json(response);
    if (response.statusCode !== 200 || !object(value) || value.offset !== offset || value.limit !== limit
      || typeof value.total !== "number" || !Number.isSafeInteger(value.total) || value.total < 0
      || !Array.isArray(value.items) || value.items.length !== Math.min(limit, Math.max(0, value.total - offset))) {
      throw protocolError(response, "批次基线分页不完整，请重新核对");
    }
    const ids = new Set<string>();
    for (const item of value.items) {
      if (!object(item) || !validId(item.id) || !validId(item.submissionId) || ids.has(item.id)) {
        throw protocolError(response, "批次基线身份无效或提交号重复，请重新核对");
      }
      ids.add(item.id);
    }
    return value;
  }

  async function upload(digest: string, path: string, signal?: AbortSignal) {
    checkDigest(digest);
    const route = "/blobs/" + digest;
    const probe = await send(route, { method: "HEAD", signal });
    probe.resume();
    if (probe.statusCode === 200) return;
    if (probe.statusCode !== 404) throw new Error("检查文件失败：HTTP " + probe.statusCode);
    const saved = await json(await send(route, {
      method: "PUT", signal, stream: req => pipeline(createReadStream(path), req),
    }));
    if (!object(saved) || saved.sha256 !== digest) throw new Error("上传后摘要不符");
  }

  async function download(digest: string, path: string) {
    checkDigest(digest);
    const { fingerprint } = await import("@just-run/paths/fingerprint");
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
    // 无交接、无调度时与地址客户端共用只检查路径。带调度的候选请求仍由 Inputs 校验策略。
    if (inputBase === undefined && resolvers === undefined && !(object(value) && Object.hasOwn(value, "schedule"))) {
      return post(mode, id, value, signal);
    }
    return post(mode, id, value, signal, async (request, slots) => {
      const { prepareInputs } = await import("@just-run/inputs");
      const signals = [options.signal, signal, resolvers?.signal].filter((s): s is AbortSignal => s !== undefined);
      const stop = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      // send 已监听连接级取消。只在本次调用有独立取消范围时隔离上传，否则保留并发去重。
      const put = signal || resolvers?.signal ? (digest: string, file: string) => upload(digest, file, stop) : upload;
      return prepareInputs(request, slots, put, inputBase, { ...resolvers, signal: stop });
    }, inputBase !== undefined);
  }

  return {
    health, submit: submit.bind(null, "regular"), submitHeld: submit.bind(null, "held"), query, wait, upload, download,
    list, batchEventTail, batchEvents: readEvents,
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
