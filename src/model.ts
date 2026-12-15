import type { AnySchema } from "ajv";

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

export interface Context extends Lease {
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

export interface Binding {
  plugin: Plugin;
  version: string;
  uses?: Quotas;
  readOnly?: boolean;
  slots?: readonly string[];
  schema?: AnySchema;
  resultSchema?: AnySchema;
}

export type Registry = ReadonlyMap<string, Binding>;

export function child(path: string, name: string | number): string {
  return path + "/" + String(name).replaceAll("~", "~0").replaceAll("/", "~1");
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
