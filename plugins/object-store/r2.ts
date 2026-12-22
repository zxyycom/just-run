import { AwsClient } from "aws4fetch";
import type { ObjectInfo, Original } from "./originals.ts";

// aws4fetch 声明引用了 DOM 别名；只在该模块内对齐 Node 的 fetch 类型。
declare module "aws4fetch" {
  type HeadersInit = NonNullable<RequestInit["headers"]>;
  type BodyInit = NonNullable<RequestInit["body"]>;
}

export const linkSeconds = 900;
export const reserveMs = linkSeconds * 1_000 + 30_000;
export type Target = { prefix: string; endpoint: string; bucket: string; scope: string };
export type Credentials = { accessKeyId: string; secretAccessKey: string };
export type Store = {
  inspect: (object: ObjectInfo, signal: AbortSignal) => Promise<number>;
  confirm: (original: Original, signal: AbortSignal) => Promise<number>;
  sign: (hash: string) => string | Promise<string>;
};
// 只传递已知阶段和处理建议，不携带 SDK、网络异常或签名地址。
export class StorageError extends Error {}
export class MissingObjectError extends StorageError {
  constructor() {
    super("对象已缺失，请用原件重新 prepare");
  }
}

type Method = "HEAD" | "GET" | "PUT";
type Presign = (path: string, options: {
  method: Method; expiresIn: number; headers?: RequestInit["headers"];
}) => string | Promise<string>;
type Send = (url: string, init: RequestInit) => Promise<Response>;

function confirmedExpiry(headers: Headers, now: number) {
  const raw = headers.get("x-amz-expiration") ?? "";
  const date = /(?:^|,\s*)expiry-date="([^"]+)"/i.exec(raw)?.[1];
  const expiry = Date.parse(date ?? "");
  const server = Date.parse(headers.get("date") ?? "");
  const skew = server - now;
  if (!Number.isFinite(skew) || Math.abs(skew) > 120_000 || !Number.isFinite(expiry)) return;
  // 以本机时钟计算保守截止时间，预留服务端时间的秒级精度误差。
  const until = expiry - Math.max(0, skew) - 1_000;
  if (until > now + reserveMs) return until;
}

export function objectPath(config: Target, hash: string) {
  return config.prefix + "/" + config.scope + "/" + hash;
}

export function storage(config: Target, presign: Presign, send: Send): Store {
  async function signedUrl(hash: string, method: Method, headers?: RequestInit["headers"]) {
    try {
      const path = objectPath(config, hash);
      const value = await presign(path, { method, headers, expiresIn: method === "GET" ? linkSeconds : 300 });
      const target = new URL(value);
      if (target.origin !== config.endpoint || target.pathname !== "/" + config.bucket + "/" + path
        || target.username || target.password || target.hash || !target.searchParams.get("X-Amz-Signature")) throw Error();
      return target.href;
    } catch {
      throw new StorageError("对象签名失败，请核对目标配置");
    }
  }
  async function request(hash: string, method: "HEAD" | "PUT", signal: AbortSignal, init?: RequestInit) {
    signal.throwIfAborted();
    const signed = await signedUrl(hash, method, init?.headers);
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await send(signed, { ...init, signal, redirect: "error", method });
      await response.body?.cancel();
    } catch {
      signal.throwIfAborted();
      throw new StorageError(method === "PUT" ? "PUT 写入结果不明，请用同一版本原件重新 prepare" : "HEAD 请求失败，请核对网络和端点");
    }
    signal.throwIfAborted();
    if (response.status === 401 || response.status === 403) {
      throw new StorageError(method + " 未获授权，请核对执行端凭据和存储权限");
    }
    return response;
  }
  async function inspect({ sha256, size, mediaType }: ObjectInfo, signal: AbortSignal) {
    const proof = await request(sha256, "HEAD", signal);
    if (proof.status === 404) throw new MissingObjectError();
    if (proof.status !== 200) throw new StorageError(`HEAD 返回 HTTP ${proof.status}，无法确认对象`);
    if (proof.headers.get("content-length") !== String(size) || proof.headers.get("content-type") !== mediaType) {
      throw new StorageError("HEAD 对象元数据不符，请核对长度和媒体类型");
    }
    const expiry = confirmedExpiry(proof.headers, Date.now());
    if (!expiry) throw new StorageError("HEAD 无法确认清理期限，请核对清理规则和本机时钟");
    return expiry;
  }
  return {
    inspect,
    sign: hash => signedUrl(hash, "GET"),
    async confirm(original, signal) {
      try {
        return await inspect(original, signal);
      } catch (error) {
        if (!(error instanceof MissingObjectError)) throw error;
      }
      const put = await request(original.sha256, "PUT", signal, {
        body: original.bytes,
        headers: { "If-None-Match": "*", "Content-Type": original.mediaType },
      });
      // 200 确认写入本次快照及类型；PUT 响应的长度和类型不是对象元数据。
      if (put.status === 200) {
        const expiry = confirmedExpiry(put.headers, Date.now());
        if (expiry) return expiry;
      } else if (put.status !== 412) {
        throw new StorageError(`PUT 返回 HTTP ${put.status}，写入结果不明，请用同一版本原件重新 prepare`);
      }
      return inspect(original, signal);
    },
  };
}

function presigner({ bucket, endpoint }: Target, credentials?: Credentials): Presign {
  try {
    const { accessKeyId, secretAccessKey } = credentials === undefined ? {
      accessKeyId: process.env.OBJECT_STORE_ACCESS_KEY_ID,
      secretAccessKey: process.env.OBJECT_STORE_SECRET_ACCESS_KEY,
    } : credentials;
    if (!/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint)
      || typeof accessKeyId !== "string" || !accessKeyId.trim()
      || typeof secretAccessKey !== "string" || !secretAccessKey.trim()) throw Error();
    const client = new AwsClient({ accessKeyId, secretAccessKey, region: "auto", service: "s3", retries: 0 });
    // 只签名，不用 SDK 发送或重试。显式签入条件头及默认会被忽略的 Content-Type。
    return async (path, { method, headers, expiresIn }) => {
      const url = endpoint + "/" + bucket + "/" + path + "?X-Amz-Expires=" + expiresIn;
      return (await client.sign(url, { method, headers, aws: { signQuery: true, allHeaders: true } })).url;
    };
  } catch {
    throw new StorageError("无法绑定私有存储，请核对执行端凭据和端点");
  }
}

export function bindR2(config: Target, credentials?: Credentials) {
  return storage(config, presigner(config, credentials), fetch);
}
