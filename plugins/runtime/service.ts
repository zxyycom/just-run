import { randomUUID } from "node:crypto";
import { asJson, checkName } from "./core/bindings.ts";
import { checkId, endpoint, jobPending, openClient } from "../../plugins/just-run/service/client.ts";
import { connectInstance } from "../../plugins/just-run/service/instances.ts";
import { object, type CallStatus, type Json } from "./core/model.ts";
import type { Runtime } from "./runtime.ts";

// 单文件兼作受信实例的启动入口，不能把启动模块写进使用方的声明依赖。
await import("../../plugins/just-run/service/child.ts");

type Target = { connect: string; tokenEnv?: string } | { instance: string };
type Options = { id?: string; signal?: AbortSignal };
type Job = { action: string; input: Json; wait: boolean };
type Status = CallStatus | "paused";
type Unfinished = Exclude<Status, "done">;
type Item = { id: "default"; taskId?: string; executionId?: string };
export type Receipt = { id: string; submissionId?: string } & (
  | { status: "done"; items: [Item & { status: "done"; result: Json }] }
  | { status: Unfinished; items: [Item & { status: Unfinished; error?: string }] }
);
export interface Service extends Runtime {
  readonly target: string;
  readonly instance: string;
  call(name: string, input: Json, options?: Options): Promise<Json>;
  submit(name: string, input: Json, options?: Options): Promise<Receipt>;
  query(id: string, options?: { signal?: AbortSignal }): Promise<Receipt>;
}

type Stage = "input" | "submit" | "query" | "wait" | "result";
export class ServiceError extends Error {
  readonly target: string;
  readonly instance: string;
  readonly id: string;
  readonly action?: string;
  readonly stage: Stage;
  readonly status: Unfinished | "closed" | "interrupted" | "unknown" | "rejected";
  readonly statusCode?: number;

  constructor(service: Pick<Service, "target" | "instance">, id: string, action: string | undefined,
    stage: Stage, status: ServiceError["status"], cause?: unknown) {
    const message = cause instanceof Error ? "：" + cause.message : "";
    super(service.target + " 提交号 " + id + (action ? " $" + action : "") + " " + stage + " " + status + message, { cause });
    this.name = "ServiceError";
    this.target = service.target;
    this.instance = service.instance;
    this.id = id;
    this.action = action;
    this.stage = stage;
    this.status = status;
    if (object(cause) && typeof cause.statusCode === "number") this.statusCode = cause.statusCode;
  }
}

// 客户端已经按 Schema 检查提交号、状态和结果；这里只接受本入口约定的单项回执。
function single(value: Json, action?: string): value is Receipt {
  if (!object(value) || !Array.isArray(value.items) || value.items.length !== 1) return false;
  const [item] = value.items;
  return object(item) && item.id === "default" && item.status === value.status
    && (action === undefined || item.action === undefined || item.action === action);
}

export async function connectService(target: string | Target): Promise<Service> {
  const spec = typeof target === "string" ? { connect: target } : target;
  if (!object(spec) || ("instance" in spec) === ("connect" in spec)
    || Object.keys(spec).some(k => k !== "connect" && k !== "instance" && (k !== "tokenEnv" || "instance" in spec))) {
    throw new Error("需要显式 connect 地址或受信 instance 名称");
  }
  const named = "instance" in spec;
  const address = named ? spec.instance : endpoint(spec.connect).origin;
  let connection: Awaited<ReturnType<typeof openClient>> | undefined = named
    ? await connectInstance(address) : await openClient({ connect: address, tokenEnv: spec.tokenEnv });
  const { instance } = connection.health;
  if (typeof instance !== "string" || !instance) throw new Error(address + "：缺少服务实例身份");
  const identity = { target: address, instance };
  const closed = new AbortController();
  const pending = new Set<Promise<Receipt>>();
  let closing: Promise<void> | undefined;

  async function request(id: string, signal: AbortSignal, job?: Job): Promise<Receipt> {
    let stage: Stage = "input";
    function check(value: Json): asserts value is Receipt {
      if (!single(value, job?.action)) throw new Error("服务未返回匹配的单项回执");
    }
    try {
      signal.throwIfAborted();
      const client = connection;
      if (!client) throw new Error("服务连接已关闭");
      checkId(id);
      let value: Json;
      if (job) {
        checkName(job.action, "action");
        const input = asJson(job.input, "$" + job.action);
        stage = "submit";
        value = await client.submit(id, { run: { ["$" + job.action]: input } }, undefined, undefined, signal);
      } else {
        stage = "query";
        value = await client.query(id, signal);
      }
      check(value);
      if (job?.wait && jobPending(value.status)) {
        stage = "wait";
        value = await client.wait(value, signal, check);
        check(value);
      }
      return value;
    } catch (cause) {
      let status: ServiceError["status"] = stage === "submit" ? "unknown" : "interrupted";
      if (closed.signal.aborted) status = "closed";
      else if (signal.aborted) status = "interrupted";
      else if (stage === "input" || (stage === "submit" && object(cause) && cause.submission === "rejected")
        || (stage === "query" && object(cause) && typeof cause.statusCode === "number"
          && cause.statusCode >= 400 && cause.statusCode < 500)) status = "rejected";
      throw new ServiceError(identity, id, job?.action, stage, status, signal.aborted ? undefined : cause);
    }
  }

  async function run(options: Options, job?: Job, queryId?: string) {
    const id = job ? (options?.id === undefined ? randomUUID() : options.id) : queryId;
    const signal = options?.signal;
    if (!object(options) || typeof id !== "string" || (job && typeof job.action !== "string")
        || (signal !== undefined && !(signal instanceof AbortSignal))) {
      throw new ServiceError(identity, typeof id === "string" ? id : "", typeof job?.action === "string" ? job.action : undefined,
        "input", "rejected", new Error("需要字符串提交号、动作名和有效的调用选项"));
    }
    const work = request(id, signal ? AbortSignal.any([closed.signal, signal]) : closed.signal, job);
    pending.add(work);
    try {
      return await work;
    } finally {
      pending.delete(work);
    }
  }

  return {
    ...identity,
    async call(action, input, options = {}) {
      const receipt = await run(options, { action, input, wait: true });
      if (receipt.status === "done") return receipt.items[0].result;
      const { error } = receipt.items[0];
      throw new ServiceError(identity, receipt.id, action, "result", receipt.status, error ? new Error(error) : undefined);
    },
    submit: (action, input, options = {}) => run(options, { action, input, wait: false }),
    query: (id, options = {}) => run(options, undefined, id),
    close() {
      closed.abort();
      connection = undefined;
      return closing ??= Promise.allSettled(pending).then(() => {});
    },
  };
}
