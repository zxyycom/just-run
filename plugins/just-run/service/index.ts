import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { checkAction, checkDigest, checkId, connect, endpoint, type Connection } from "../../../src/client.ts";
import { readDocument } from "../../../src/config.ts";
import { object, type Json } from "../../../src/model.ts";
import { parseRequest } from "../../../src/request.ts";
import { command } from "../terminal.ts";

export const serve = command<{ config: string }>(async ({ config }) => {
  const { serve: launch, runServiceChild } = await import("../../../src/server.ts");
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

type Submission = Connection & { id?: string; inputs?: boolean; target: string; input?: string };

export const submit = command<Submission>(async ({ id = randomUUID(), inputs, target, input, ...options }) => {
  checkId(id);
  let request: Json = input === undefined ? await readDocument(target) : { run: { ["$" + target]: input } };
  const base = input === undefined ? dirname(resolve(target)) : process.cwd();
  if (object(request) && "scheduler" in request) {
    const { scheduler, ...business } = request;
    if (!object(scheduler) || Object.keys(scheduler).length !== 1) throw new Error("scheduler 需要 config 或 connect");
    // 请求文件不能自己授权加载受信配置，也不能把本机素材或授权转发到另一地址。
    if (typeof scheduler.config === "string") {
      if (!options.config || resolve(options.config) !== resolve(base, scheduler.config)) {
        throw new Error("scheduler.config 必须与显式授权的 --config 一致");
      }
    } else if (typeof scheduler.connect === "string") {
      if (options.config || (!options.connect && (options.tokenEnv || inputs)) ||
          (options.connect && endpoint(options.connect).origin !== endpoint(scheduler.connect).origin)) {
        throw new Error("请用 --connect 明确指定同一个入口");
      }
      options.connect = scheduler.connect;
    } else throw new Error("scheduler 需要 config 或 connect");
    request = business;
  }
  return (await connect(options)).submit(id, request, inputs ? base : undefined);
});

export const health = command<Connection>(async options => (await connect(options)).health);
export const shutdown = command<Connection>(async options => {
  if (options.start) throw new Error("shutdown 不支持 --start");
  return (await connect(options)).shutdown();
});

type Job = Connection & { id: string };

// --start 可能启动常驻服务，先拒绝本地可以判定的无效请求。
function jobClient(id: string, options: Connection) {
  checkId(id);
  return connect(options);
}

export const status = command<Job>(async ({ id, ...options }) => (await jobClient(id, options)).query(id));
export const wait = command<Job>(async ({ id, ...options }) => (await jobClient(id, options)).wait(id));

function page(name: string, value: string | undefined, min: number, max: number) {
  if (value === undefined) return;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) throw new Error(name + " 分页参数无效");
  return n;
}

export const list = command<Connection & { offset?: string; limit?: string }>(async ({ offset, limit, ...options }) => {
  const from = page("offset", offset, 0, Number.MAX_SAFE_INTEGER);
  const size = page("limit", limit, 1, 100);
  return (await connect(options)).list(from, size);
});

export const fetch = command<Connection & { digest: string; path: string }>(async ({ digest, path, ...options }) => {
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

export const manage = command<Connection & { action: string; input?: string }>(async ({ action, input, ...options }) => {
  checkAction(action);
  const params = input === undefined ? {} : parseRequest(input, "json");
  return (await connect(options)).manage(action, params);
});
