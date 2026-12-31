import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  checkAction, checkDigest, checkId, connect as explicit, endpoint,
  type Connection, type ExecutionControl,
} from "./client.ts";
import { readControl, readSelection } from "./host/control.ts";
import { checkEventQuery, eventSequence } from "./host/batch-events.ts";
import { configureInstance, connectInstance } from "./instances.ts";
import { checkName, object } from "@just-run/contracts";
import { parseRequest } from "@just-run/dsl/document";
import { readCommandInput, readInvocation } from "@just-run/inputs/invocation";
import { command } from "@just-run/cli/terminal";

type Target = Connection & { instance?: string; connectOnly?: boolean };

function connect(options: Target) {
  if ((options.start !== undefined && typeof options.start !== "boolean") ||
      (options.connectOnly !== undefined && typeof options.connectOnly !== "boolean")) {
    throw new Error("start 和 connectOnly 需要布尔值");
  }
  if (options.start && options.connectOnly) throw new Error("--start 与 --connect-only 或只读预览互斥");
  if (options.config !== undefined || options.connect !== undefined) {
    if (options.instance !== undefined) throw new Error("--instance 不能与 --config、--connect 并用");
    return explicit(options);
  }
  const { instance = "default" } = options;
  return connectInstance(instance, options);
}

type Setup = Target & { name?: string; listen: string; autoStart?: boolean; idleTimeoutMs?: string };
export const configure = command<Setup>(async ({ name, instance, listen, autoStart = false, idleTimeoutMs, config, connect }) => {
  if (config !== undefined || connect !== undefined || (instance !== undefined && name !== undefined)) {
    throw new Error("configure 只接受一个实例名和 --listen 地址");
  }
  if (idleTimeoutMs !== undefined && (typeof idleTimeoutMs !== "string" || !/^\d+$/.test(idleTimeoutMs))) {
    throw new Error("--idle-timeout-ms 需要正整数毫秒数");
  }
  const timeout = idleTimeoutMs === undefined ? undefined : Number(idleTimeoutMs);
  return configureInstance(name ?? instance ?? "default", listen, autoStart, timeout);
});

export const start = command<Target>(async options => (await connect({ ...options, start: true })).health);

export const serve = command<{ config: string }>(async ({ config }) => {
  const { serve: launch, runServiceChild } = await import("./server.ts");
  // 外部调用方也能用 fork 启动前台命令并等待同一份就绪回执。
  if (process.send) return runServiceChild(config);
  try {
    const service = await launch(config);
    return { instance: service.instance, started: true };
  } catch (error) {
    if (!object(error) || error.code !== "EADDRINUSE") throw error;
    return { ...(await connect({ config })).health, started: false };
  }
});

type Submission = Target & { id?: string; inputs?: boolean; held?: boolean; target: string; input?: string };

export const submit = command<Submission>(async ({ id = randomUUID(), inputs, held, target, input, ...options }) => {
  checkId(id);
  if (held !== undefined && typeof held !== "boolean") throw new Error("held 需要布尔值");
  if (inputs !== undefined && typeof inputs !== "boolean") throw new Error("inputs 需要布尔值");
  if (input !== undefined) {
    if (typeof input !== "string" || typeof target !== "string") throw new Error("需要服务端动作名和字符串输入");
    checkName(target, "target");
  }
  let { request, base, stdin } = await readInvocation(target, input);
  if (object(request) && "scheduler" in request) {
    const { scheduler, ...business } = request;
    if (!object(scheduler) || Object.keys(scheduler).length !== 1) throw new Error("scheduler 需要 config 或 connect");
    // 请求文件不能自己授权加载受信配置，也不能把本机素材或授权转发到另一地址。
    if (typeof scheduler.config === "string") {
      if (!options.config || resolve(options.config) !== resolve(base, scheduler.config)) {
        throw new Error("scheduler.config 必须与显式授权的 --config 一致");
      }
    } else if (typeof scheduler.connect === "string") {
      if (options.instance !== undefined || options.config !== undefined || (options.connect === undefined
          ? options.tokenEnv !== undefined || inputs
          : endpoint(options.connect).origin !== endpoint(scheduler.connect).origin)) {
        throw new Error("请用 --connect 明确指定同一个入口");
      }
      options.connect = scheduler.connect;
    } else throw new Error("scheduler 需要 config 或 connect");
    request = business;
  }
  const client = await connect(options);
  const send = held ? client.submitHeld : client.submit;
  return inputs ? send(id, request, base, { stdin }) : send(id, request);
});

export const health = command<Target>(async options => (await connect(options)).health);
export const shutdown = command<Target>(async options => {
  if (options.start) throw new Error("shutdown 不支持 --start");
  return (await connect({ ...options, connectOnly: true })).shutdown();
});

type Job = Target & { id: string };

// --start 可能启动常驻服务，先拒绝本地可以判定的无效请求。
function jobClient(id: string, options: Target) {
  checkId(id);
  return connect(options);
}

export const status = command<Job>(async ({ id, ...options }) => (await jobClient(id, options)).query(id));
export const wait = command<Job>(async ({ id, ...options }) => (await jobClient(id, options)).wait(id));

export const executionControl = command<Target & ExecutionControl>(async ({ id, op, executionIds, ...options }) => {
  const input = readControl({ id, op, executionIds });
  return (await connect(options)).controlExecutions(input);
});

export const executions = command<Target & { executionIds: string[] }>(async ({ executionIds, ...options }) => {
  const ids = readSelection(executionIds);
  return (await connect(options)).queryExecutions(ids);
});

export const controlStatus = command<Target & { id: string }>(async ({ id, ...options }) => {
  checkId(id, "操作号");
  return (await connect(options)).queryControl(id);
});

function page(name: string, value: string | undefined, min: number, max: number) {
  if (value === undefined) return;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) throw new Error(name + " 分页参数无效");
  return n;
}

export const list = command<Target & { offset?: string; limit?: string; at?: string }>(async ({ offset, limit, at, ...options }) => {
  const from = page("offset", offset, 0, Number.MAX_SAFE_INTEGER);
  const size = page("limit", limit, 1, 100);
  if (at !== undefined && eventSequence(at) === undefined) throw new Error("at 需要批次事件游标");
  return (await connect(options)).list(from, size, at);
});

type EventPage = Target & { after?: string; until?: string; limit?: string };
export const events = command<EventPage>(async ({ after, until, limit, ...options }) => {
  if (after === undefined) {
    if (until !== undefined || limit !== undefined) throw new Error("指定 --until 或 --limit 时需要上次的 after 游标");
    return (await connect(options)).batchEventTail();
  }
  const query = checkEventQuery({ after, until, limit: page("limit", limit, 1, 100) });
  return (await connect(options)).batchEvents(query);
});

export const fetch = command<Target & { digest: string; path: string }>(async ({ digest, path, ...options }) => {
  checkDigest(digest);
  return (await connect(options)).download(digest, path);
});

type Client = Awaited<ReturnType<typeof connect>>;
function control(operation: Parameters<Client["control"]>[1]) {
  return command<Job & { item?: string }>(async ({ id, item, ...options }) => {
    return (await jobClient(id, options)).control(id, operation, item);
  });
}

export const pause = control("pause");
export const resume = control("resume");
export const stop = control("stop");
export const rerun = control("rerun");
export const cleanup = control("cleanup");

type Management = Target & { action: string; input?: string; file?: string };
export const manage = command<Management>(async ({ action, input, file, ...options }) => {
  checkAction(action);
  if (input !== undefined && file !== undefined) throw new Error("内联 JSON 和 --file 只能指定一个");
  const params = file !== undefined ? await readCommandInput(file) : input === undefined ? {} : parseRequest(input, "json");
  if (!object(params)) throw new Error(action + "：管理参数需要对象");
  if ("dryRun" in params && typeof params.dryRun !== "boolean") throw new Error(action + "：dryRun 需要布尔值");
  if (action === "preview-attach" || params.dryRun === true) options.connectOnly = true;
  return (await connect(options)).manage(action, params);
});
