import { AwsClient } from "aws4fetch";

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
  inspect: (hash: string, size: number, signal: AbortSignal, media: string) => Promise<number>;
  confirm: (hash: string, bytes: Buffer<ArrayBuffer>, signal: AbortSignal, media: string) => Promise<number>;
  sign: (hash: string) => string | Promise<string>;
};
export class MissingObjectError extends Error {}
export class BindingError extends Error {}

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
      throw Error("对象签名失败，请核对目标配置");
    }
  }
  // 网络异常可能包含完整的签名地址，只传递请求阶段和调用方取消原因。
  async function request(hash: string, method: "HEAD" | "PUT", signal: AbortSignal, init?: RequestInit) {
    signal.throwIfAborted();
    try {
      const signed = await signedUrl(hash, method, init?.headers);
      signal.throwIfAborted();
      const response = await send(signed, { ...init, signal, redirect: "error", method });
      await response.body?.cancel();
      signal.throwIfAborted();
      return response;
    } catch {
      signal.throwIfAborted();
      throw Error(method + " 请求失败");
    }
  }
  async function inspect(hash: string, size: number, signal: AbortSignal, media: string) {
    const proof = await request(hash, "HEAD", signal);
    if (proof.status === 404) throw new MissingObjectError();
    if (proof.status !== 200) throw Error("lookup unconfirmed");
    const expiry = confirmedExpiry(proof.headers, Date.now());
    if (!expiry || proof.headers.get("content-length") !== String(size)
      || proof.headers.get("content-type") !== media) throw Error("unconfirmed object");
    return expiry;
  }
  return {
    inspect,
    sign: hash => signedUrl(hash, "GET"),
    async confirm(hash, bytes, signal, media) {
      try {
        return await inspect(hash, bytes.length, signal, media);
      } catch (error) {
        if (!(error instanceof MissingObjectError)) throw error;
      }
      const put = await request(hash, "PUT", signal, {
        body: bytes,
        headers: { "If-None-Match": "*", "Content-Type": media },
      });
      // 200 确认写入本次快照及类型；PUT 响应的长度和类型不是对象元数据。
      if (put.status === 200) {
        const expiry = confirmedExpiry(put.headers, Date.now());
        if (expiry) return expiry;
      } else if (put.status !== 412) throw Error("write unconfirmed");
      return inspect(hash, bytes.length, signal, media);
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
    throw new BindingError("无法绑定私有存储，请核对执行端凭据和端点");
  }
}

export function bindR2(config: Target, credentials?: Credentials) {
  return storage(config, presigner(config, credentials), fetch);
}
