import { addAbortListener } from "node:events";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { object } from "../../src/model.ts";
import parseYaml from "../yaml.ts";
import { read } from "./files.ts";

// 实现由受信装配端提供；配置只选择名字和传入数据，不加载代码。
export type SettingsProviders = Record<string, (options: unknown, signal?: AbortSignal) => unknown | Promise<unknown>>;
type Selection = { plugin: string; profile?: string; field: string; from: string };
type Permission = { plugin: string; profile: string; field: string };
type Binding = { use: string; with: Record<string, unknown>; allow: Permission[] };

function permission(entry: unknown): entry is Permission {
  return object(entry) && Object.keys(entry).length === 3
    && typeof entry.plugin === "string" && !!entry.plugin.trim()
    && typeof entry.profile === "string" && !!entry.profile.trim()
    && typeof entry.field === "string" && !!entry.field.trim();
}

function envValue(options: unknown, env: NodeJS.ProcessEnv) {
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

export function createProviderReader(context: { home?: string; env?: NodeJS.ProcessEnv; providers?: SettingsProviders } = {}) {
  const { home = homedir(), env = process.env, providers = {} } = context;
  return async (selection: Selection, signal?: AbortSignal): Promise<unknown> => {
    if (signal?.aborted) throw new Error("提供方取值已取消");
    if (!isAbsolute(home) || process.platform === "win32" && !/^[a-z]:[\\/]/i.test(home)) {
      throw new Error("提供方绑定需要本机绝对路径的用户目录");
    }
    let binding: Binding;
    try {
      const text = read(join(home, ".config/jr/settings/.providers.yaml"));
      if (text === undefined) throw Error();
      const data = parseYaml(text);
      if (!object(data) || !object(data.providers) || !Object.hasOwn(data.providers, selection.from)) throw Error();
      const candidate = data.providers[selection.from];
      if (!object(candidate) || typeof candidate.use !== "string" || !candidate.use.trim() || !object(candidate.with)
        || !Array.isArray(candidate.allow) || !candidate.allow.every(permission)) throw Error();
      binding = { use: candidate.use, with: candidate.with, allow: candidate.allow };
    } catch {
      throw new Error("提供方绑定读取或格式无效");
    }
    if (!binding.allow.some(entry => entry.plugin === selection.plugin
      && entry.profile === (selection.profile ?? "default") && entry.field === selection.field)) {
      throw new Error("提供方绑定未授权此插件、配置或字段");
    }
    const use = binding.use;
    let provider: SettingsProviders[string] | undefined;
    try {
      provider = use === "env" ? options => envValue(options, env) : Object.getOwnPropertyDescriptor(providers, use)?.value;
    } catch {
      throw new Error("提供方实现未启用");
    }
    if (typeof provider !== "function") throw new Error("提供方实现未启用");
    if (signal?.aborted) throw new Error("提供方取值已取消");
    let subscription: Disposable | undefined;
    try {
      const work = Promise.resolve().then(() => {
        if (signal?.aborted) throw Error();
        return provider(binding.with, signal);
      });
      const result = signal ? await Promise.race([work, new Promise<never>((_, reject) => {
        subscription = addAbortListener(signal, () => reject(new Error()));
      })]) : await work;
      if (signal?.aborted) throw Error();
      return result;
    } catch {
      throw new Error(signal?.aborted ? "提供方取值已取消" : "提供方取值失败，请检查实现及参数");
    } finally {
      subscription?.[Symbol.dispose]();
    }
  };
}
