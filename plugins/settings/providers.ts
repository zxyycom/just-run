import { addAbortListener } from "node:events";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { object } from "@just-run/contracts/values";
import parseYaml from "@just-run/dsl/yaml";
import { read } from "./files.ts";

// 实现由受信装配端提供；配置只选择名字和传入数据，不加载代码。
export type SettingsProviders = Record<string, (options: unknown, signal?: AbortSignal) => unknown | Promise<unknown>>;
export type ProviderEnv = Record<string, string | undefined>;
export type ProviderSelection = { plugin: string; profile?: string; field: string; from: string };
type Permission = { plugin: string; profile: string; field: string };

const providerFile = ".config/jr/settings/.providers.yaml";

// 授权表和动作目标都要求本机绝对路径；Windows 上排除盘符相对路径和网络共享。
export function localProviderRoot(value: unknown): value is string {
  return typeof value === "string" && isAbsolute(value)
    && (process.platform !== "win32" || /^[a-z]:[\\/]/i.test(value));
}

function name(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

function permission(entry: unknown): entry is Permission {
  return object(entry) && Object.keys(entry).length === 3
    && name(entry.plugin) && name(entry.profile) && name(entry.field);
}

function envValue(options: unknown, env: ProviderEnv) {
  if (!object(options)) throw Error();
  const names = Object.keys(options);
  const variable = (name: unknown) => {
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(name) || !Object.hasOwn(env, name)) throw Error();
    const value = env[name];
    if (typeof value !== "string") throw Error();
    return value;
  };
  if (names.length === 1 && names[0] === "name") return variable(options.name);
  if (names.length === 2 && names.includes("accessKeyId") && names.includes("secretAccessKey")) {
    return { accessKeyId: variable(options.accessKeyId), secretAccessKey: variable(options.secretAccessKey) };
  }
  throw Error();
}

// 两种消费方式共享受信文件与精确授权，但不能互相执行对方的绑定。
export function selectProvider({ plugin, profile = "default", field, from }: ProviderSelection, home: string) {
  if (![plugin, profile, field, from].every(name)) throw new Error("提供方选择需要插件、配置、字段和绑定名");
  if (!localProviderRoot(home)) {
    throw new Error("提供方绑定需要本机绝对路径的用户目录");
  }
  let text;
  try {
    text = read(join(home, providerFile));
  } catch {
    throw new Error("无法读取 .providers.yaml，请检查权限、文件类型和 UTF-8 编码");
  }
  if (text === undefined) throw new Error("缺少受信提供方配置 .providers.yaml");
  let data;
  try {
    data = parseYaml(text);
  } catch {
    throw new Error(".providers.yaml 语法无效");
  }
  if (!object(data) || !object(data.providers)) throw new Error(".providers.yaml 需要 providers 对象");
  if (!Object.hasOwn(data.providers, from)) throw new Error(".providers.yaml 中没有所选绑定");
  const candidate = data.providers[from];
  if (!object(candidate) || !name(candidate.use) || !object(candidate.with)
    || !Array.isArray(candidate.allow) || !candidate.allow.every(permission)) {
    throw new Error("提供方绑定格式无效，请检查 use、with 和 allow");
  }
  if (!candidate.allow.some(entry => entry.plugin === plugin && entry.profile === profile && entry.field === field)) {
    throw new Error("提供方绑定未授权此插件、配置或字段");
  }
  return { use: candidate.use, with: candidate.with };
}

// 停止等待不等于强制停止实现。竞争只交付成功或取消之一，后台仍由实现持有并收尾。
export async function withProviderCancellation<T>(
  signal: AbortSignal | undefined, cancelled: () => Error, start: () => Promise<T> | T,
): Promise<T> {
  if (!signal) return start();
  if (signal.aborted) throw cancelled();
  const work = Promise.resolve().then(() => {
    if (signal.aborted) throw cancelled();
    return start();
  });
  let subscription: Disposable | undefined;
  try {
    const result = await Promise.race([work, new Promise<never>((_, reject) => {
      subscription = addAbortListener(signal, () => reject(cancelled()));
    })]);
    if (signal.aborted) throw cancelled();
    return result;
  } catch (error) {
    throw signal.aborted ? cancelled() : error;
  } finally {
    subscription?.[Symbol.dispose]();
  }
}

export function createProviderReader(context: { home?: string; env?: ProviderEnv; providers?: SettingsProviders } = {}) {
  const { home = homedir(), env = process.env, providers = {} } = context;
  const cancelled = () => new Error("提供方取值已取消");
  return async (selection: ProviderSelection, signal?: AbortSignal): Promise<unknown> => {
    if (signal?.aborted) throw cancelled();
    const binding = selectProvider(selection, home);
    if (binding.use === "action") throw new Error("动作绑定不能作为取值提供方");
    const use = binding.use;
    let provider: unknown;
    try {
      provider = use === "env" ? (options: unknown) => envValue(options, env) : Object.getOwnPropertyDescriptor(providers, use)?.value;
    } catch {
      throw new Error("提供方实现未启用");
    }
    if (typeof provider !== "function") throw new Error("提供方实现未启用");
    return withProviderCancellation(signal, cancelled, async () => {
      try {
        return await provider(binding.with, signal);
      } catch {
        throw new Error("提供方取值失败，请检查实现及参数");
      }
    });
  };
}
