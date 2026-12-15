import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createBlobs } from "../../src/blobs.ts";
import { object, type Binding, type Context, type Faults, type Json } from "../../src/model.ts";
import { faultName } from "./faults.ts";

export type Content = { sha256: string; size: number };

export function content(value: unknown): value is Content {
  return object(value) && Object.keys(value).length === 2
    && typeof value.sha256 === "string" && /^[0-9a-f]{64}$/.test(value.sha256)
    && typeof value.size === "number" && Number.isSafeInteger(value.size) && value.size > 0;
}

export function publicUrl(value: unknown): string {
  if (typeof value !== "string") throw new Error("素材链接需要字符串");
  const url = URL.parse(value);
  if (!url || !["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("素材需要不带凭据或签名参数的 HTTP(S) 链接");
  }
  return value;
}

export const contentSchema = {
  type: "object", additionalProperties: false, required: ["sha256", "size"],
  properties: { sha256: { type: "string", pattern: "^[0-9a-f]{64}$" }, size: { type: "integer", minimum: 1 } },
};

export const expression = { type: "object", minProperties: 1, maxProperties: 1, propertyNames: { pattern: "^\\$.+" } };

type Upload = {
  root: string;
  version: string;
  endpoint: string;
  faultName?: string;
  scope: string;
  authorize: () => boolean;
  timeoutMs?: number;
};

// 受信端点：按摘要寻址，HEAD 和条件 PUT 共用同一代号。只有确认失效才换代。
// 宿主命中 done 不再进 default，因此每个新位置都要在 key 里只读核验。
export function createUpload(options: Upload): Binding {
  const { root, version, scope, authorize, timeoutMs = 30_000 } = options;
  const endpoint = new URL(publicUrl(options.endpoint));
  const name = faultName(options.faultName ?? endpoint.href);
  if (!endpoint.pathname.endsWith("/") || !scope.trim()) throw new Error("上传需要以 / 结尾的端点和账号范围");
  const blobs = createBlobs(root);

  function permitted() {
    if (authorize() !== true) throw new Error("未授权向指定端点发布素材");
  }

  async function source(input: Json, ctx: Context) {
    permitted();
    if (!object(input) || !("from" in input)) throw new Error("独立上传需要 from");
    const file = await ctx.get(input.from);
    if (!content(file)) throw new Error("上传需要托管内容引用");
    return file;
  }

  // 只接受受信端点明确的停服信号，裸 503、429 等未解释的错误走连续计数。
  function failure(faults: Faults, reply?: Response) {
    const offline = reply?.headers.get("x-upload-fault") === "upload-offline";
    faults.observe(name, offline ? "upload-offline" : "unknown");
  }

  async function probe(file: Content, faults: Faults, verifying = false) {
    const url = new URL(file.sha256, endpoint).href;
    if (!await blobs.has(file.sha256)) throw new Error("托管素材缺失或损坏，请按原摘要补件");
    if ((await stat(join(root, file.sha256))).size !== file.size) throw new Error("托管素材大小与声明不符");
    permitted();
    if (!verifying && faults.stopped(name)) return;
    const reply = await fetch(url, { method: "HEAD", redirect: "error", signal: AbortSignal.timeout(timeoutMs) })
      .catch(() => {
        failure(faults);
        throw new Error("上传链接核验超时或连接失败，未补传");
      });
    const generation = reply.headers.get("x-upload-generation");
    if (!generation || !/^[\w-]{1,100}$/.test(generation)
      || (reply.status !== 404 && reply.status !== 410 && !(reply.status === 200
        && reply.headers.get("etag") === '"' + file.sha256 + '"'
        && reply.headers.get("content-length") === String(file.size)))) {
      failure(faults, reply);
      throw new Error("上传链接核验不确定，未补传（HTTP " + reply.status + "）");
    }
    // 缺件只表示接下来要做 PUT，不能用它冲掉连续上传失败。
    if (reply.status === 200) faults.observe(name, null);
    return { url, generation, valid: reply.status === 200 };
  }

  // 只合并正在进行的只读请求，不用超时缓存掩盖失效，也不让一个等待者取消其他人。
  const checking = new WeakMap<Faults, Map<string, ReturnType<typeof probe>>>();
  async function inspect(file: Content, ctx: Context, executing = false) {
    const { faults, signal } = ctx;
    const id = file.sha256 + ":" + file.size;
    const group = checking.get(faults) ?? new Map<string, ReturnType<typeof probe>>();
    checking.set(faults, group);
    for (;;) {
      signal.throwIfAborted();
      if (faults.stopped(name)) {
        if (executing) await ctx.save({ stage: "preparing" });
        await faults.wait(name, signal);
        continue;
      }
      let pending = group.get(id);
      if (!pending) {
        pending = probe(file, faults).finally(() => group.delete(id));
        group.set(id, pending);
      }
      const link = await pending;
      if (link) return link;
    }
  }

  async function publish(input: Json, ctx: Context, progress?: Json) {
    const file = await source(input, ctx);
    const { faults, signal } = ctx;
    // 已经保存 PUT 意图的调用即使在停发期间也只核验原单，不再进入上传分支。
    if (progress !== undefined && !(object(progress) && progress.stage === "preparing")) {
      const link = await probe(file, faults, true);
      if (!object(progress) || progress.stage !== "uploading" || !link?.valid
        || progress.sha256 !== file.sha256 || progress.generation !== link.generation
        || progress.endpoint !== endpoint.href || progress.scope !== scope) {
        throw new Error("上传受理不明，须核对原端点，未重发");
      }
      return { url: link.url, sha256: file.sha256 };
    }
    for (;;) {
      const link = await inspect(file, ctx, true);
      signal.throwIfAborted();
      if (link.valid) return { url: link.url, sha256: file.sha256 };
      if (faults.stopped(name)) continue;
      await ctx.save({ stage: "uploading", sha256: file.sha256, generation: link.generation, endpoint: endpoint.href, scope });
      if (faults.stopped(name)) continue;
      const stream = await blobs.get(file.sha256);
      try {
        permitted();
        signal.throwIfAborted();
        if (faults.stopped(name)) continue;
        const init: RequestInit = {
          method: "PUT", duplex: "half", headers: { "content-length": String(file.size),
            "if-none-match": "*", "x-upload-generation": link.generation },
          body: Readable.toWeb(stream), signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)]),
        };
        const reply = await fetch(link.url, { ...init, redirect: "error" }).catch(() => {
          if (!signal.aborted) failure(faults);
          throw new Error("上传结果不明，请核对端点");
        });
        const accepted = reply.ok || reply.status === 412;
        if (!accepted) failure(faults, reply);
        await reply.body?.cancel();
        if (!accepted) throw new Error("上传未确认（HTTP " + reply.status + "）");
      } finally {
        stream.destroy();
      }
      const verified = await probe(file, faults, true);
      if (!verified?.valid || verified.generation !== link.generation) throw new Error("上传后链接未通过核验");
      return { url: link.url, sha256: file.sha256 };
    }
  }

  return {
    version, slots: ["/from"],
    schema: { type: "object", additionalProperties: false, properties: { from: { anyOf: [contentSchema, expression] } } },
    plugin: {
      async key(input, ctx) {
        const file = await source(input, ctx);
        const { generation } = await inspect(file, ctx);
        permitted();
        return [file.sha256, endpoint.href, scope, generation];
      },
      // 仅核对当前授权，不求键、读取素材或探测端点。真正使用时仍复核。
      default: Object.assign(publish, { checkPermission: permitted }),
      cancel(progress) {
        if (!object(progress) || progress.stage !== "preparing") throw new Error("上传可能已外发，须核对原端点");
      },
      resume: (progress, ctx) => publish(ctx.input, ctx, progress),
    },
  };
}
