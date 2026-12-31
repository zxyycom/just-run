import { createReadStream, type ReadStream } from "node:fs";
import { finished } from "node:stream/promises";
import { defaultTTLSeconds } from "./policy.ts";
import { AwsClient } from "aws4fetch";
import type { ObjectInfo, Original } from "./originals.ts";

/** @internal 只为源码中的 aws4fetch 补齐 DOM 别名，不随访问包交付该模块扩展。 */
declare module "aws4fetch" {
  type HeadersInit = NonNullable<RequestInit["headers"]>;
  type BodyInit = NonNullable<RequestInit["body"]>;
}

export type Target = { prefix: string; endpoint: string; bucket: string; scope: string };
export type Credentials = { accessKeyId: string; secretAccessKey: string };
export type Store = {
  inspect: (object: ObjectInfo, signal: AbortSignal) => Promise<number | null>;
  confirm: (original: Original, signal: AbortSignal) => Promise<number | null>;
  sign: (hash: string, ttlSeconds?: number) => string | Promise<string>;
  read: (hash: string, signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>;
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

function httpDate(value: string) {
  // 只接受规范 HTTP 日期；Date.parse 会接受其他格式并归一化无效日历日期。
  if (value.length !== 29 || !value.endsWith(" GMT")) return NaN;
  const ms = Date.parse(value);
  return new Date(ms).toUTCString() === value ? ms : NaN;
}

function confirmedExpiry(headers: Headers, now: number): number | null {
  const raw = headers.get("x-amz-expiration");
  const dateHeader = headers.get("date");
  if (!Number.isSafeInteger(now)) throw new StorageError("本机时钟异常");
  const server = dateHeader === null ? null : httpDate(dateHeader);
  if (server !== null && !Number.isFinite(server)) throw new StorageError("存储响应 Date 格式无效");
  if (server !== null && Math.abs(server - now) > 120_000) throw new StorageError("存储响应与本机时钟偏差过大");
  if (raw === null) return null;
  const date = /^expiry-date="([^"]+)"(?:,\s*rule-id="[^"]*")?$/i.exec(raw)?.[1];
  const expiry = date === undefined ? NaN : httpDate(date);
  if (!Number.isFinite(expiry)) throw new StorageError("存储响应清理日期格式无效");
  if (server === null) throw new StorageError("存储响应缺少 Date，无法核对清理日期");
  const until = expiry - Math.max(0, server - now) - 1_000;
  if (until <= now) throw new StorageError("对象清理期限已到");
  return until;
}

function discard(response: Response) {
  // 不等待未使用的响应体；取消失败不能覆盖已收到的 HTTP 状态。
  void response.body?.cancel().catch(() => {});
}

function checkPermission({ status }: Response, method: Method) {
  if (status === 401 || status === 403) {
    throw new StorageError(`${method} 返回 HTTP ${status}，未获授权，请核对执行端凭据和存储权限`);
  }
}

export function objectPath(config: Target, hash: string) {
  return config.prefix + "/" + config.scope + "/" + hash;
}

export function storage(config: Target, presign: Presign, send: Send): Store {
  async function signedUrl(hash: string, method: Method, headers?: RequestInit["headers"], ttlSeconds = defaultTTLSeconds) {
    try {
      if (!/^[a-f0-9]{64}$/.test(hash)) throw Error();
      const path = objectPath(config, hash);
      const value = await presign(path, { method, headers, expiresIn: method === "GET" ? ttlSeconds : 300 });
      const target = new URL(value);
      if (target.origin !== config.endpoint || target.pathname !== "/" + config.bucket + "/" + path
        || target.username || target.password || target.hash || !target.searchParams.get("X-Amz-Signature")) throw Error();
      return target.href;
    } catch {
      throw new StorageError("对象签名失败，请核对目标配置");
    }
  }
  async function request(hash: string, method: Method, signal: AbortSignal, init?: RequestInit) {
    signal.throwIfAborted();
    const signed = await signedUrl(hash, method, init?.headers).catch(error => {
      signal.throwIfAborted();
      throw error;
    });
    signal.throwIfAborted();
    try {
      return await send(signed, { ...init, signal, redirect: "error", method });
    } catch {
      signal.throwIfAborted();
      throw new StorageError(method === "PUT" ? "PUT 写入结果不明，请用同一版本原件重新 prepare" : method + " 请求失败，请核对网络和端点");
    }
  }
  async function inspect({ sha256, size, mediaType }: ObjectInfo, signal: AbortSignal) {
    const proof = await request(sha256, "HEAD", signal);
    discard(proof);
    signal.throwIfAborted();
    checkPermission(proof, "HEAD");
    if (proof.status === 404) throw new MissingObjectError();
    if (proof.status !== 200) throw new StorageError(`HEAD 返回 HTTP ${proof.status}，无法确认对象`);
    if (proof.headers.get("content-length") !== String(size) || proof.headers.get("content-type") !== mediaType) {
      throw new StorageError("HEAD 对象元数据不符，请核对长度和媒体类型");
    }
    return confirmedExpiry(proof.headers, Date.now());
  }
  return {
    inspect,
    sign: (hash, ttlSeconds) => signedUrl(hash, "GET", undefined, ttlSeconds),
    async read(hash, signal) {
      const response = await request(hash, "GET", signal);
      const partial = response.headers.has("content-range");
      if (signal.aborted || response.status !== 200 || !response.body || partial) {
        discard(response);
        signal.throwIfAborted();
        checkPermission(response, "GET");
        if (response.status === 404) throw new StorageError("GET 返回 HTTP 404，对象已缺失，请核对回执");
        if (response.status === 206 || partial) throw new StorageError("GET 返回部分响应，无法读取完整对象");
        if (response.status !== 200) throw new StorageError(`GET 返回 HTTP ${response.status}，无法读取对象`);
        throw new StorageError("GET 响应体缺失，无法读取对象");
      }
      // 只移交完整 GET 的响应体；调用方负责读完或取消。
      return response.body;
    },
    async confirm(original, signal) {
      try {
        return await inspect(original, signal);
      } catch (error) {
        if (!(error instanceof MissingObjectError)) throw error;
      }
      signal.throwIfAborted();
      const stream = "file" in original ? createReadStream(original.file, { signal }) : undefined;
      const closed = stream && finished(stream, { cleanup: true }).catch(() => {});
      let consumedBytes = 0;
      async function* chunks(source: ReadStream) {
        for await (const chunk of source) {
          consumedBytes += chunk.byteLength;
          yield chunk;
        }
      }
      const upload = stream && chunks(stream);
      let put: Response;
      try {
        put = await request(original.sha256, "PUT", signal, {
          body: ("bytes" in original ? original.bytes : upload) as unknown as NonNullable<RequestInit["body"]>,
          headers: { "If-None-Match": "*", "Content-Type": original.mediaType, "Content-Length": String(original.size) },
          ...(stream ? { duplex: "half" } : {}),
        });
        discard(put);
        signal.throwIfAborted();
        checkPermission(put, "PUT");
        // 定长请求发完最后一段即可收到 200，此时文件流不一定已通知 EOF。
        if (put.status === 200 && stream && consumedBytes !== original.size) {
          throw new StorageError("PUT 快照未完整发送，写入结果不明，请用同一版本原件重新 prepare");
        }
      } finally {
        stream?.destroy();
        if (upload) await upload.return(undefined).catch(() => {});
        await closed;
      }
      signal.throwIfAborted();
      // 200 确认写入本次快照及类型；PUT 响应的长度和类型不是对象元数据。
      if (put.status === 200) {
        const expiry = confirmedExpiry(put.headers, Date.now());
        if (expiry !== null) return expiry;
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
