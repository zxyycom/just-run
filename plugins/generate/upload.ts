import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createBlobs } from "../../src/blobs.ts";
import { object, type Binding, type Context, type Json } from "../../src/model.ts";
import { faultName, faultRound } from "./faults.ts";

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
  function offline(reply: Response) {
    return reply.headers.get("x-upload-fault") === "upload-offline";
  }

  type Round = ReturnType<typeof faultRound>;
  const generationId = /^[\w-]{1,100}$/;
  async function probe(file: Content, round: Round, signal: AbortSignal, expected?: string) {
    const url = new URL(file.sha256, endpoint).href;
    if (!await blobs.has(file.sha256)) throw new Error("托管素材缺失或损坏，请按原摘要补件");
    if ((await stat(join(root, file.sha256))).size !== file.size) throw new Error("托管素材大小与声明不符");
    permitted();
    if (!expected && !round.current()) return;
    signal.throwIfAborted();
    const timed = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const reply = await fetch(url, { method: "HEAD", redirect: "error", signal: timed })
      .catch(() => {
        if (!signal.aborted || timed.reason !== signal.reason) round.observe("unknown");
        throw new Error("上传链接核验超时或连接失败，未补传");
      });
    const generation = reply.headers.get("x-upload-generation");
    const valid = reply.status === 200 && reply.headers.get("etag") === '"' + file.sha256 + '"'
      && reply.headers.get("content-length") === String(file.size);
    // 只有发布前的缺件才允许 PUT。写后或接续必须确认同代，不能先清零再判错。
    const missing = !expected && (reply.status === 404 || reply.status === 410);
    const stopped = offline(reply);
    if (stopped || !generation || !generationId.test(generation)
      || (!valid && !missing) || (expected && generation !== expected)) {
      round.observe(stopped ? "upload-offline" : "unknown");
      throw new Error("上传链接核验不确定，未补传（HTTP " + reply.status + "）");
    }
    if (valid) round.observe(null);
    return { url, generation, valid };
  }

  // 只合并同一轮的在途核验。最后一个等待者退出才中止 HEAD，本地停止不计图床故障。
  type Check = { controller: AbortController; result: ReturnType<typeof probe>; waiters: number };
  const checking = new WeakMap<Round, Map<string, Check>>();
  async function inspect(file: Content, ctx: Context, executing = false) {
    const { faults, signal } = ctx;
    const id = file.sha256 + ":" + file.size;
    for (;;) {
      signal.throwIfAborted();
      if (faults.stopped(name)) {
        if (executing) await ctx.save({ stage: "preparing" });
        await faults.wait(name, signal);
        continue;
      }
      const round = faultRound(faults, name);
      const group = checking.get(round) ?? new Map<string, Check>();
      checking.set(round, group);
      let pending = group.get(id);
      if (!pending) {
        const controller = new AbortController();
        pending = { controller, result: probe(file, round, controller.signal), waiters: 0 };
        group.set(id, pending);
      }
      pending.waiters++;
      const stopped = Promise.withResolvers<never>();
      const abort = () => stopped.reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      try {
        const link = await Promise.race([pending.result, stopped.promise]);
        signal.throwIfAborted();
        if (link && round.current()) return { ...link, round };
      } finally {
        signal.removeEventListener("abort", abort);
        if (--pending.waiters === 0) {
          group.delete(id);
          pending.controller.abort();
        }
      }
    }
  }

  async function publish(input: Json, ctx: Context, progress?: Json) {
    const file = await source(input, ctx);
    const { faults, signal } = ctx;
    // 已经保存 PUT 意图的调用即使在停发期间也只核验原单，不再进入上传分支。
    if (progress !== undefined && !(object(progress) && progress.stage === "preparing")) {
      if (!object(progress) || progress.stage !== "uploading" || progress.sha256 !== file.sha256
        || typeof progress.generation !== "string" || !generationId.test(progress.generation)
        || progress.endpoint !== endpoint.href || progress.scope !== scope) {
        throw new Error("上传受理不明，须核对原端点，未重发");
      }
      const link = await probe(file, faultRound(faults, name), signal, progress.generation);
      if (!link) throw new Error("上传受理不明，未重发");
      return { url: link.url, sha256: file.sha256 };
    }
    for (;;) {
      const link = await inspect(file, ctx, true);
      signal.throwIfAborted();
      if (link.valid) return { url: link.url, sha256: file.sha256 };
      if (!link.round.current()) continue;
      await ctx.save({ stage: "uploading", sha256: file.sha256, generation: link.generation, endpoint: endpoint.href, scope });
      if (!link.round.current()) continue;
      const stream = await blobs.get(file.sha256);
      try {
        permitted();
        signal.throwIfAborted();
        if (!link.round.current()) continue;
        const timed = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
        const init: RequestInit = {
          method: "PUT", duplex: "half", headers: { "content-length": String(file.size),
            "if-none-match": "*", "x-upload-generation": link.generation },
          body: Readable.toWeb(stream), signal: timed,
        };
        const reply = await fetch(link.url, { ...init, redirect: "error" }).catch(() => {
          if (!signal.aborted || timed.reason !== signal.reason) link.round.observe("unknown");
          throw new Error("上传结果不明，请核对端点");
        });
        const stopped = offline(reply);
        const accepted = !stopped && (reply.ok || reply.status === 412);
        if (!accepted) link.round.observe(stopped ? "upload-offline" : "unknown");
        await reply.body?.cancel();
        if (!accepted) throw new Error("上传未确认（HTTP " + reply.status + "）");
      } finally {
        stream.destroy();
      }
      await probe(file, link.round, signal, link.generation);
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
