import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import type { createBlobs } from "../../src/blobs.ts";
import { object, type Context, type Json } from "../../src/model.ts";

export type MediaRoot = string | Pick<ReturnType<typeof createBlobs>, "get">;
export type Order = {
  model: string;
  state: "queued" | "running" | "completed" | "failed" | "unknown";
  taskId?: string;
  attempt?: string;
  expected?: number;
  reason?: string;
};

// 稳定摘要用于恢复时核对顺序；有时效的下载地址和授权只留在 read 的闭包内。
export type Output = {
  ref: string;
  read(): Promise<{ data: Uint8Array; extension: string }>;
};
export type Plan = {
  expected?: number;
  preview: Record<string, Json>;
  submit(ctx: Context, order: Order, save: (prepared?: Json) => Promise<void>): Promise<Output[] | undefined>;
};

// 单卡渠道在 save(prepared) 前完成补件。prepared 是可重开的小型引用，不含素材或凭据。
export type Dispatch = { mode: "observe" } | {
  mode: "single";
  // 单次 open 的事件订阅由动作在本次外发/跟踪退出时清理；close 可重复调用，不撤单。
  close?(): void;
  beforeSend?(signal: AbortSignal, attempt: string): Promise<{ reason: string; retryMs: number } | undefined>;
  reconcile(attempt: string, signal: AbortSignal): Promise<string>;
  withdraw(id: string, attempt: string): Promise<void>;
};

// version 标识线路及适配器版本。原单恢复时只有相同的线路才可接续。
export type Channel = {
  version: string;
  dependencies: string[];
  dispatch?: Dispatch;
  plan(input: Record<string, Json>, root: MediaRoot, preview: boolean, prepared?: Json): Promise<Plan>;
  query(ctx: Context, order: Order, started?: () => Promise<void>): Promise<Output[] | undefined>;
};
export type Provider = {
  profiles(): Promise<{ name: string; models: string[] }[]>;
  open(profile: string, model: string): Promise<Channel>;
};

export function validDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 100;
}

// 渠道模块和托管目录都由宿主指定，不接受网络路径、盘符相对路径或设备名。
export function localPath(path: string) {
  if (!isAbsolute(path) || path.includes("\0") || /^[\\/]{2}/.test(path)) return false;
  if (process.platform !== "win32") return true;
  if (!/^[a-z]:[\\/]/i.test(path)) return false;
  const device = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\s*\.|$)/i;
  return path.slice(3).split(/[\\/]/).every(part =>
    part === "." || part === ".." || !(/[<>:"|?*\x00-\x1f]|[ .]$/.test(part) || device.test(part)));
}

function isProvider(value: unknown): value is Provider {
  return object(value) && typeof value.profiles === "function" && typeof value.open === "function";
}

// 模块由启动进程选择。请求和项目发行描述均不能指定要执行的文件。
export async function loadProvider(): Promise<Provider> {
  const file = process.env.JR_GENERATE_PROVIDER;
  if (!file || !file.endsWith(".mjs") || !localPath(file)) {
    throw new Error("JR_GENERATE_PROVIDER 需要受信渠道模块的本机绝对路径（.mjs）");
  }
  let provider: unknown;
  try {
    provider = (await import(pathToFileURL(file).href)).default;
  } catch {
    throw new Error("无法加载 JR_GENERATE_PROVIDER，请检查渠道模块及依赖");
  }
  if (!isProvider(provider)) throw new Error("JR_GENERATE_PROVIDER 默认导出需要 profiles 和 open 方法");
  return provider;
}
