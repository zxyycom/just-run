import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { environmentPolicy, type storagePolicy } from "./policy.ts";

export function localAbsolute(path: unknown): path is string {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0") || /^[\\/]{2}/.test(path)) return false;
  // Windows 的单斜杠路径还依赖进程所在盘符。
  return process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path);
}

export function destination(env: NodeJS.ProcessEnv) {
  const {
    OBJECT_STORE_ACCOUNT: account, OBJECT_STORE_BUCKET: bucket, OBJECT_STORE_PREFIX: prefix,
    OBJECT_STORE_SCOPE: name, OBJECT_STORE_INDEX: file,
  } = env;
  return storageTarget({ account, bucket, prefix, scope: name, index: file },
    "请设置 OBJECT_STORE_ACCOUNT、BUCKET、PREFIX、SCOPE 和本机 INDEX 绝对路径（均带 OBJECT_STORE_ 前缀）",
    environmentPolicy(env));
}

export function storageTarget(
  { account, bucket, prefix, scope: name, index: file }: Record<"account" | "bucket" | "prefix" | "scope" | "index", unknown>,
  diagnostic: string,
  policy: ReturnType<typeof storagePolicy>,
) {
  if (typeof account !== "string" || !/^[a-f0-9]{32}$/.test(account)
    || typeof bucket !== "string" || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
    || typeof prefix !== "string" || !/^[\w-]+(?:\/[\w-]+)*$/.test(prefix) || prefix.length > 128
    || typeof name !== "string" || !/^[\w.-]{1,80}$/.test(name)
    || !localAbsolute(file)) {
    throw Error(diagnostic);
  }
  const endpoint = "https://" + account + ".r2.cloudflarestorage.com";
  // 版本区分媒体类型契约；权限或存储目标变化时隔离对象与本地确认。
  const identity = ["object-store-v2", endpoint, bucket, prefix, name];
  const scope = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return { endpoint, bucket, prefix, scope, file, policy };
}
