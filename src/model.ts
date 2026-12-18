import type { Contract } from "../plugins/schema/index.ts";
export type { Contract };

export type Json = null | boolean | number | string | Json[] | { [name: string]: Json };
export type Quotas = Record<string, number>;
export interface Schedule {
  limits?: Quotas;
  priority?: number;
}

export type Admission = { ok: true } | {
  ok: false;
  paused?: boolean;
  reasons: {
    name: string;
    scope: "shared" | "batch";
    used: number;
    limit: number;
    amount: number | string;
  }[];
};

export interface Lease {
  setUsage(uses: Quotas): Admission;
  wait(): Promise<void>;
}

export interface Invocation {
  callId: string;
  checkpoint?: () => Promise<void>;
  retain: () => boolean;
  batchId: string;
  id: string;
  path: string[];
  action: string;
  binding: Binding;
  schedule: Schedule;
  signal: AbortSignal;
}

export type CallStatus = "queued" | "running" | "unconfirmed" | "failed" | "cancelled" | "done";

export interface Dispatch {
  disposeBatch?(batchId: string): void;
  check(tasks: readonly Task[], registry: Registry, batchId: string, schedule: Schedule): void;
  recover(callId: string, path: string[], action: string, version: string, status: CallStatus): void;
  watch?(callId: string, path: string[], signal: AbortSignal): () => void;
  execute(info: Invocation, start: (lease: Lease) => Promise<Json>): Promise<Json>;
}

export type Task = {
  id: string;
  action: string;
  input: Json;
  // 输入相对指针 → 原文中的 JSON Pointer，根为 ""。
  sources: Record<string, string>;
};

export const faultReasons = ["unknown", "site-offline", "account-unpaid", "credential-invalid", "upload-offline"] as const;
export type FaultReason = typeof faultReasons[number];
export type Faults = {
  stopped(name: string): boolean;
  wait(name: string, signal: AbortSignal): Promise<void>;
  observe(name: string, reason: FaultReason | null): void;
};

// 项目加载器用这个内部入口提交已经展开的组合，不占用普通插件的命名方法。
export const compose = Symbol("compose");

export interface Context extends Lease {
  [compose]?(
    tasks: readonly Task[], bindings: Registry, schedule?: Schedule, prefix?: string,
  ): Promise<{ id: string; result: Json }[]>;
  readonly action: string;
  readonly input: Json;
  readonly signal: AbortSignal;
  readonly faults: Faults;
  get(value: Json): Promise<Json>;
  checkPermission(expression: Json): void;
  call(expression: Json, input?: Json): Promise<Json>;
  save(progress: Json): Promise<void>;
  fail(reason: string): never;
  report(progress: Json): void;
}

type Handler = (input: Json, ctx: Context) => unknown;
export interface Plugin {
  default: Handler & { checkPermission?: () => void };
  key?: Handler;
  resume?: Handler;
  cancel?: Handler;
}

export interface Binding extends Contract {
  plugin: Plugin;
  version: string;
  // 托管的源码和安装包可在同一公开版本下有多个实现。
  revision?: string;
  // 只有已冻结请求的组合可按原位置重新进入，普通动作仍须凭进度接续。
  [compose]?: true;
  uses?: Quotas;
  readOnly?: boolean;
  slots?: readonly string[];
  opaque?: readonly string[];
  callbacks?: Record<string, Contract>;
}

export type Registry = ReadonlyMap<string, Binding>;

export function child(path: string, name: string | number): string {
  return path + "/" + String(name).replaceAll("~", "~0").replaceAll("/", "~1");
}

// 输入是已校验的 JSON Pointer。只有 URI 片段需要由引用入口先做百分号解码。
export function pointerParts(path: string): string[] {
  return path.split("/").slice(1).map(key => key.replaceAll("~1", "/").replaceAll("~0", "~"));
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}
