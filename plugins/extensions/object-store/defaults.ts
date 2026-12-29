import { homedir } from "node:os";
import options from "./options.json" with { type: "json" };
import { createSettings, createProviderReader, type SettingsProviders } from "@just-run/settings";
import { objectStoreClient } from "./local.ts";
import { localAbsolute } from "./paths.ts";
import { storagePolicy } from "./policy.ts";
import { StorageError, type Credentials } from "./r2.ts";
import { storageTarget } from "./settings.ts";

export type ObjectStoreContext = {
  cwd?: string; home?: string; jrHome?: string; env?: NodeJS.ProcessEnv; providers?: SettingsProviders;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function selectObjectStore(profile?: string, context: ObjectStoreContext = {}) {
  const { cwd = process.cwd(), home = homedir(), env = process.env, jrHome = env.JR_HOME || undefined, providers } = context;
  if (!localAbsolute(home)) throw Error("对象存储需要本机绝对路径的用户目录");
  // 绑定以 default 表示未命名配置，不允许另一个目标借用同一授权名。
  if (typeof profile === "string" && profile.toLowerCase() === "default") {
    throw Error("对象存储 profile 名 default 保留给未命名配置，请省略 --profile");
  }
  if (jrHome !== undefined && !localAbsolute(jrHome)) throw Error("对象存储需要本机绝对路径 JR_HOME");
  const settings = createSettings(options.settings, { cwd, home, jrHome, env, profile });
  const { values, sources } = await settings.resolve().catch(() => {
    // 下层错误可能包含输入路径；这里只给出与本次选择对应的操作。
    const named = profile === undefined ? "" : " --profile <配置名>";
    throw Error("无法使用对象存储的 JR Settings；用 settings check <挂载名>" + named + " 核对配置；"
      + "尚未初始化时用 settings init <挂载名> --scope user" + named + " 创建并填写设置");
  });
  const origin = sources.account;
  if ((origin !== "global" && origin !== "user")
    || Object.keys(values).some(field => sources[field] !== origin && sources[field] !== "default")) {
    throw Error("对象存储目标、路径、限额、链接时长和凭据引用必须来自同一受信设置层");
  }
  const { account, bucket, prefix, scope, index, root = cwd, blobs } = values;
  const target = storageTarget({ account, bucket, prefix, scope, index },
    "对象存储的 JR Settings 目标无效，请核对账户、桶、前缀、授权域和本机 index 绝对路径", storagePolicy(values));
  if (!localAbsolute(root)) throw Error("对象存储 root 需要本机绝对路径");
  if (blobs !== undefined && !localAbsolute(blobs)) throw Error("对象存储 blobs 需要本机绝对路径");
  const files = { OBJECT_STORE_ROOT: root, OBJECT_STORE_BLOBS: blobs };
  const reference = values.credentials;
  if (!isRecord(reference) || typeof reference.from !== "string") throw Error("对象存储需要 credentials.from 凭据引用");
  const { from } = reference;
  const read = createProviderReader({ home, env, providers });
  const credentials = async (signal: AbortSignal): Promise<Credentials> => {
    const check = () => {
      if (signal.aborted) throw new DOMException("对象存储取值已取消", "AbortError");
    };
    check();
    let result: unknown;
    try { result = await read({ plugin: options.settings.id, profile, field: "credentials", from }, signal); }
    catch { check(); throw new StorageError("无法取得对象存储凭据，请核对受信绑定与授权"); }
    check();
    try {
      if (!isRecord(result)) throw Error();
      const { accessKeyId, secretAccessKey } = result;
      if (typeof accessKeyId !== "string" || !accessKeyId.trim()
        || typeof secretAccessKey !== "string" || !secretAccessKey.trim()) throw Error();
      return { accessKeyId, secretAccessKey };
    } catch {
      check();
      throw new StorageError("对象存储凭据无效");
    }
  };
  return { target, files, credentials };
}

export async function openObjectStore(profile?: string, context: ObjectStoreContext = {}) {
  const binding = await selectObjectStore(profile, context);
  return objectStoreClient(() => binding);
}
