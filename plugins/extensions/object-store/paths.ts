import { isAbsolute } from "node:path";

export type Files = { OBJECT_STORE_ROOT?: string; OBJECT_STORE_BLOBS?: string };

export function environmentFiles(env: NodeJS.ProcessEnv): Files {
  const { OBJECT_STORE_ROOT, OBJECT_STORE_BLOBS } = env;
  return { OBJECT_STORE_ROOT, OBJECT_STORE_BLOBS };
}

export function localAbsolute(path: unknown): path is string {
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0") || /^[\\/]{2}/.test(path)) return false;
  // Windows 的单斜杠路径还依赖进程所在盘符。
  return process.platform !== "win32" || /^[a-z]:[\\/]/i.test(path);
}
