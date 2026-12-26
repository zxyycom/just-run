export type Schema = boolean | Record<string, unknown>;
export interface Contract {
  schema?: Schema;
  resultSchema?: Schema;
}

export type Json = null | boolean | number | string | Json[] | { [name: string]: Json };

// 只传声明及其定位依据，不把项目的私有动作或依赖表带到公开描述。
export type SettingsSource = { version: string; value: Json } & (
  { file: string; provider?: never }
  // 制品的来源键只作比较，不是文件地址。
  | { file?: never; provider?: string }
);

export type Quotas = Record<string, number>;
export type TaskRelations = { dependsOn?: string[]; observes?: string[] };
export interface ResourcePolicy {
  limits?: Quotas;
  resources?: Record<string, Quotas>;
  map?: Record<string, string>;
}
export interface Schedule extends ResourcePolicy {
  relations?: Record<string, TaskRelations>;
}

export type Admission = { ok: true } | {
  ok: false;
  paused?: boolean;
  exceeded?: boolean;
  reasons: {
    name: string;
    scope: "shared" | "batch";
    paused?: true;
    used: number;
    limit: number;
    amount: number | string;
  }[];
};

export type UsageOptions = { id: string; signal?: AbortSignal; timeoutMs?: number };
export type UsageCancellation = "cancelled" | "granted" | "exceeded" | "missing";

export interface Lease {
  setUsage(uses: Quotas): Admission;
  requestUsage(uses: Quotas, options: UsageOptions): Promise<void>;
  cancelUsage(id: string): UsageCancellation;
  wait(): Promise<void>;
}

export interface Invocation {
  callId: string;
  checkpoint?: () => Promise<void>;
  rejectQueued?: () => void;
  retain: () => boolean;
  batchId: string;
  id: string;
  path: string[];
  action: string;
  binding: Binding;
  signal: AbortSignal;
}

export type CallStatus = "queued" | "running" | "unconfirmed" | "failed" | "cancelled" | "done";

// 调用仍须保留原票或接续依据；不等同于宿主回执的等待或暂停状态。
export function isUnsettledCall(status: unknown) {
  return status === "queued" || status === "running" || status === "unconfirmed";
}

export type CallWaiter = Pick<Invocation, "callId" | "path" | "signal"> & (
  | { root: true; parentCallId?: never }
  | { root: false; parentCallId?: string }
);
export type RecoveredCall = Pick<Invocation, "callId" | "path" | "action" | "rejectQueued"> & {
  version: string; status: CallStatus;
};

export interface Dispatch {
  initialKey?(batchId: string, id: string): string | undefined;
  withdrawDemand?(batchId: string, id: string): void;
  withdrawInitial?(callId: string): boolean;
  disposeBatch?(batchId: string): void;
  unconfirmed?(callId: string): void;
  policyFor?(batchId: string, schedule: ResourcePolicy): ResourcePolicy;
  registeredPolicy?(batchId: string): ResourcePolicy | undefined;
  check(tasks: readonly Task[], registry: Registry, batchId: string, schedule: ResourcePolicy): void;
  recover(call: RecoveredCall): void;
  watch?(waiter: CallWaiter): () => void;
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
export const compose: unique symbol = Symbol("compose");
export type Load = (action: string, input: Json) => Promise<Registry>;
export type ActionSource = { limits?: Quotas } & (
  | { registry: Registry; load?: never }
  | { load: Load; registry?: never }
);

// 仅本地命令的直接目标可用。不属于业务输入、调用快照或跨进程请求。
export interface CliContext {
  readonly command: string;
  readonly cwd: string;
  readonly consumerDir?: string;
  readonly commandDir?: string;
  stdin(): AsyncIterable<Uint8Array | string>;
}

export interface Context extends Lease {
  readonly cli?: CliContext;
  [compose]?(
    tasks: readonly Task[], bindings: Registry, schedule?: Schedule, prefix?: string, load?: Load,
  ): Promise<{ id: string; result: Json }[]>;
  readonly action: string;
  readonly input: Json;
  readonly signal: AbortSignal;
  /** 最外层调用未能交付结果时，撤销准备随结果交付的临时资源。 */
  readonly discardSignal?: AbortSignal;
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

export type MissingOptionalPackage = { alias: string; package: string };
export type UnverifiedCallback = MissingOptionalPackage & { action: string };

export interface Binding extends Contract {
  plugin: Plugin;
  version: string;
  // 提供方声明的可选直接依赖尚未安装，导出契约未知。
  unavailable?: MissingOptionalPackage;
  previewCallbacks?: () => readonly UnverifiedCallback[] | undefined;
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

export function plainObject(value: unknown): value is Record<string, unknown> {
  return object(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

export function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  // every 会跳过稀疏数组中的空位。
  for (const item of value) if (typeof item !== "string") return false;
  return true;
}

export function text(value: unknown, at: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(at + "：需要非空字符串");
  return value;
}

export function checkName(name: unknown, location: string): asserts name is string {
  if (typeof name !== "string" || !name || name.trim() !== name || name.startsWith("$") || name === "ref" || name === "merge") {
    throw new Error(location + "：实例名不能留空、带首尾空白、以 $ 开头或使用保留名 ref、merge");
  }
}

export function jsonPointer(root: Json, ref: Json, at: string) {
  if (typeof ref !== "string" || !(ref === "#" || ref.startsWith("#/"))) {
    throw new Error(at + "：$ref 只接受文档内 # JSON Pointer");
  }
  let source: string;
  try {
    source = decodeURIComponent(ref.slice(1));
  } catch {
    throw new Error(at + "：$ref 百分号编码无效");
  }
  if (/~(?![01])/.test(source)) throw new Error(at + "：$ref 仅支持 ~0 和 ~1 转义");
  let value = root;
  for (const key of pointerParts(source)) {
    if (Array.isArray(value) && /^(0|[1-9]\d*)$/.test(key) && Object.hasOwn(value, key)) {
      value = value[Number(key)];
    } else if (object(value) && Object.hasOwn(value, key)) {
      value = value[key];
    } else {
      throw new Error(at + "：$ref 引用不存在，#" + source);
    }
  }
  return { value, source };
}

export function readQuotas(value: unknown, path: string, kind: "limits" | "uses"): Quotas {
  if (!plainObject(value)) throw new Error(path + "：需要具名额度对象");
  const minimum = kind === "uses" ? 1 : 0;
  return Object.fromEntries(Object.entries(value).map(([name, amount]) => {
    if (!name || name.trim() !== name) throw new Error(path + "：额度名不能留空或带首尾空白");
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < minimum) {
      throw new Error(child(path, name) + "：需要不小于 " + minimum + " 的安全整数");
    }
    return [name, amount];
  }));
}

export interface Runtime {
  call(name: string, input: Json, options?: { signal?: AbortSignal }): Promise<Json>;
  close(): Promise<void>;
}

export interface LocalRuntime extends Runtime {
  faults: {
    inspect(): { name: string; reason: FaultReason; count: number; stopped: boolean }[];
    restore(name: string): Promise<void>;
  };
}

export function moduleParts(module: string, location: string) {
  const [path, member, extra] = module.split("#");
  if (!path.trim() || member?.trim() === "" || extra !== undefined) {
    throw new Error(location + "：需要 模块路径 或 模块路径#导出名");
  }
  return { path, member };
}
