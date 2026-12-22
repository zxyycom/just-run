import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

// 配置只指定目标和本机路径。凭据另由发起请求或签名的执行端提供。
export function storageProfile(name: unknown = "default") {
  if (typeof name !== "string" || !/^[\w-]{1,64}$/.test(name)) throw Error("存储配置名仅允许 1–64 位字母、数字、下划线或连字符");
  const file = join(homedir(), ".config", "jr-object-store", name + ".json");
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw Error();
    const env: NodeJS.ProcessEnv = {};
    for (const field of ["ACCOUNT", "BUCKET", "PREFIX", "SCOPE", "INDEX", "ROOT", "BLOBS"]) {
      const key = "OBJECT_STORE_" + field;
      const value: unknown = Reflect.get(data, key);
      if (value === undefined && (field === "ROOT" || field === "BLOBS")) continue;
      if (typeof value !== "string" || !value.trim()) throw Error();
      env[key] = value;
    }
    return env;
  } catch {
    throw Error("无法读取存储配置，请核对 ~/.config/jr-object-store/" + name + ".json 和 OBJECT_STORE_ 字段");
  }
}

export function localAbsolute(path: string | undefined): path is string {
  if (typeof path !== "string" || !isAbsolute(path) || /^[\\/]{2}/.test(path)) return false;
  // Windows 的单斜杠路径还依赖进程所在盘符。
  return process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path);
}

export function destination(env: NodeJS.ProcessEnv) {
  const {
    OBJECT_STORE_ACCOUNT: account, OBJECT_STORE_BUCKET: bucket, OBJECT_STORE_PREFIX: prefix,
    OBJECT_STORE_SCOPE: name, OBJECT_STORE_INDEX: file,
  } = env;
  if (typeof account !== "string" || !/^[a-f0-9]{32}$/.test(account)
    || typeof bucket !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
    || typeof prefix !== "string" || !/^[\w-]+(?:\/[\w-]+)*$/.test(prefix) || prefix.length > 128
    || typeof name !== "string" || !/^[\w.-]{1,80}$/.test(name)
    || !localAbsolute(file)) {
    throw Error("请设置 OBJECT_STORE_ACCOUNT、BUCKET、PREFIX、SCOPE 和本机 INDEX 绝对路径（均带 OBJECT_STORE_ 前缀）");
  }
  const endpoint = "https://" + account + ".r2.cloudflarestorage.com";
  // 版本区分媒体类型契约；权限或存储目标变化时隔离对象与本地确认。
  const identity = ["object-store-v2", endpoint, bucket, prefix, name];
  const scope = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return { endpoint, bucket, prefix, scope, file };
}
