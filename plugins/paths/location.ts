import { dirname, isAbsolute, relative, resolve } from "node:path";

export function address(parent: string, ref: string) {
  if (!ref.trim() || /[\0\r\n]/.test(ref)) throw new Error("来源无效");
  if (parent.startsWith("https:") || (!isAbsolute(ref) && /^[a-z][\w+.-]*:/i.test(ref))) {
    const url = URL.parse(ref, parent.startsWith("https:") ? parent : undefined);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.hash) {
      throw new Error("远程来源仅支持不含凭据和片段的 HTTPS 地址");
    }
    return url.href;
  }
  return resolve(dirname(parent), ref);
}

// 只比较解析后的地址。Windows 路径按平台规则比较，HTTPS 和缓存键保留原文。
export function sameLocation(a: string, b: string) {
  return a === b || isAbsolute(a) && isAbsolute(b) && relative(a, b) === "";
}
