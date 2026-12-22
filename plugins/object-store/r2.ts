export const linkSeconds = 900;
export const reserveMs = linkSeconds * 1_000 + 30_000;
export type Target = { prefix: string; endpoint: string; bucket: string; scope: string };
export type Store = {
  confirm: (hash: string, bytes: Buffer<ArrayBuffer>, signal: AbortSignal, media: string) => Promise<number>;
  sign: (hash: string) => string;
};

export type Reader = {
  inspect: (hash: string, size: number, signal: AbortSignal, media: string) => Promise<number>;
};
export class MissingObjectError extends Error {}

type Method = "HEAD" | "GET" | "PUT";
type Presign = (path: string, options: { method: Method; expiresIn: number }) => string;
type Send = (url: string, init: RequestInit) => Promise<Response>;

function expiryDate(headers: Headers) {
  const raw = headers.get("x-amz-expiration") ?? "";
  const date = /(?:^|,\s*)expiry-date="([^"]+)"/i.exec(raw)?.[1];
  return Date.parse(date ?? "");
}

function expires(headers: Headers, length: number, media: string) {
  const expiry = expiryDate(headers);
  const now = Date.now();
  const server = Date.parse(headers.get("date") ?? "");
  const size = Number(headers.get("content-length"));
  const type = headers.get("content-type");
  if (size !== length || type !== media) {
    throw Error("unconfirmed object");
  }
  const skew = server - now;
  if (!Number.isFinite(skew) || Math.abs(skew) > 120_000 || !Number.isFinite(expiry)) {
    throw Error("unconfirmed object");
  }
  // 以本机时钟计算保守截止时间，预留服务端时间的秒级精度误差。
  return expiry - Math.max(0, skew) - 1_000;
}

export function objectPath(config: Target, hash: string) {
  return config.prefix + "/" + config.scope + "/" + hash;
}

function signedUrl(config: Target, presign: Presign) {
  return (hash: string, method: Method) => {
    const path = objectPath(config, hash);
    const value = presign(path, { method, expiresIn: method === "GET" ? linkSeconds : 300 });
    const target = new URL(value);
    if (target.origin !== config.endpoint || target.pathname !== "/" + config.bucket + "/" + path ||
        !target.searchParams.has("X-Amz-Signature")) throw Error("unexpected storage target");
    return value;
  };
}

export function storage(config: Target, presign: Presign, send: Send): Store & Reader {
  const url = signedUrl(config, presign);
  async function inspect(hash: string, size: number, signal: AbortSignal, media: string) {
    signal.throwIfAborted();
    const proof = await send(url(hash, "HEAD"), { signal, redirect: "error", method: "HEAD" });
    signal.throwIfAborted();
    if (proof.status === 404) throw new MissingObjectError();
    if (proof.status !== 200) throw Error("lookup unconfirmed");
    return expires(proof.headers, size, media);
  }
  return {
    inspect,
    sign: hash => url(hash, "GET"),
    async confirm(hash, bytes, signal, media) {
      try {
        return await inspect(hash, bytes.length, signal, media);
      } catch (error) {
        if (!(error instanceof MissingObjectError)) throw error;
        signal.throwIfAborted();
        const target = url(hash, "PUT");
        const put = await send(target, {
          signal, redirect: "error", method: "PUT", body: bytes,
          headers: { "If-None-Match": "*", "Content-Type": media },
        });
        if (put.status !== 200 && put.status !== 412) throw Error("write unconfirmed");
      }
      return inspect(hash, bytes.length, signal, media);
    },
  };
}

// Bun 仅在存储进程和受信出链端提供，不向 JR 的 Node 宿主注入全局类型。
type Profile = { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string };
declare const Bun: {
  secrets: { get(options: { service: string; name: string }): Promise<string | null> };
  S3Client: new (options: Profile & { region: string; virtualHostedStyle: boolean }) => { presign: Presign };
};

function parseProfile(data: unknown, bucketName: string): Profile {
  if (typeof data !== "object" || !data || !("endpoint" in data) || typeof data.endpoint !== "string" ||
      !("bucket" in data) || data.bucket !== bucketName || !("accessKeyId" in data) || typeof data.accessKeyId !== "string" ||
      !("secretAccessKey" in data) || typeof data.secretAccessKey !== "string") throw Error("invalid storage profile");
  const { endpoint, bucket, accessKeyId, secretAccessKey } = data;
  return { endpoint, bucket, accessKeyId, secretAccessKey };
}

export async function objectProfile({ bucket, credential }: { bucket: string; credential?: string }) {
  if (!credential) throw Error("missing credential reference");
  const value = await Bun.secrets.get({ service: "jr-object-store", name: credential });
  if (!value) throw Error("missing credential");
  return parseProfile(JSON.parse(value), bucket);
}

function presigner(config: Target, data: Profile): Presign {
  if (data.bucket !== config.bucket || data.endpoint !== config.endpoint || !data.accessKeyId || !data.secretAccessKey) {
    throw Error("storage binding mismatch");
  }
  const client = new Bun.S3Client({
    endpoint: config.endpoint, bucket: config.bucket, region: "auto", virtualHostedStyle: false,
    accessKeyId: data.accessKeyId, secretAccessKey: data.secretAccessKey,
  });
  return (path, options) => client.presign(path, options);
}

export function createSigner(config: Target, profile: Profile) {
  const url = signedUrl(config, presigner(config, profile));
  return { sign: (hash: string) => url(hash, "GET") };
}

export function bindR2(config: Target, data: Profile, send: Send) {
  return storage(config, presigner(config, data), send);
}

export class BindingError extends Error {}
