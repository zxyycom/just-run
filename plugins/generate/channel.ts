import { hash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createBlobs, fingerprint } from "../../src/blobs.ts";
import { object, type Json } from "../../src/model.ts";
import type { submission } from "./faults.ts";
import { publicUrl } from "./upload.ts";

export type Prompt = {
  model: string;
  prompt: string;
  backend: Record<string, Json>;
  media: Record<string, string[]>;
  orderedMedia: { role: string; source: "url"; url: string }[];
  duration?: number;
  ratio?: string;
  resolution?: string;
};

type Site = {
  model: string;
  origin: string;
  credential(name: string): symbol;
  site: { request(spec: {
    method: "GET" | "POST"; path: string; body?: unknown;
    headers?: { authorization: { credential: symbol; format: "bearer" } };
  }): Promise<{ ok: boolean; status: number; body: unknown }> };
};

// 只从受信绑定取得模块和站点；JS 负责组包、解包，不能通过请求参数切换站点。
export type Channel = {
  submit(input: Prompt, ctx: Site): Promise<unknown>;
  query(task: { id: string; model: string }, ctx: Site): Promise<unknown>;
};
export type Connection = {
  module: Channel;
  authorize: () => boolean;
  origin: string;
  model: string;
  apiKey?: () => string;
  outputOrigins?: string[];
  timeoutMs?: number;
};

export function taskId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
}

export function connect(options: Connection) {
  const { module, model, apiKey, authorize, timeoutMs = 60_000 } = options;
  const base = new URL(publicUrl(options.origin));
  if (base.pathname !== "/") throw new Error("渠道 origin 只能包含协议、域名及端口");
  const origin = base.origin;
  const outputs = new Set([origin, ...(options.outputOrigins ?? []).map(item => new URL(publicUrl(item)).origin)]);
  const key = Symbol("apiKey");

  type Sending = {
    gate: ReturnType<typeof submission>;
    phase: "preparing" | "held" | "sent" | "cancelled";
    closed?: boolean;
    status?: number;
  };
  function site(method: "POST" | "GET", signal: AbortSignal, sending?: Sending): Site {
    let used = false;
    return {
      origin, model,
      credential(name) {
        if (name !== "apiKey" || !apiKey) throw new Error("渠道缺少凭据绑定");
        return key;
      },
      site: {
        async request(spec) {
          const url = new URL(spec.path, origin);
          if (url.origin !== origin || url.username || url.password || spec.method !== method || used || sending?.closed) {
            throw new Error("渠道请求与绑定的站点或阶段不符");
          }
          used = true;
          const headers = new Headers();
          const auth = spec.headers?.authorization;
          if (auth) {
            if (auth.credential !== key || auth.format !== "bearer" || !apiKey) throw new Error("凭据引用无效");
            headers.set("authorization", "Bearer " + apiKey());
          }
          const body = JSON.stringify(spec.body);
          if (body !== undefined) headers.set("content-type", "application/json");
          const timed = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
          signal.throwIfAborted();
          // 渠道可能异步组包。最后一次检查与 fetch 之间不让出执行权。
          if (sending) {
            if (authorize() !== true) throw new Error("提交前授权已撤回");
            if (sending.gate.blocked()) {
              sending.phase = "held";
              throw new Error("生成依赖已停发");
            }
            sending.phase = "sent";
          }
          try {
            const response = await fetch(url, { method, headers, body, signal: timed, redirect: "error" });
            if (sending) sending.status = response.status;
            const data = await response.json().catch(error => {
              if (error instanceof SyntaxError) return null;
              throw error;
            });
            return { ok: response.ok, status: response.status, body: data };
          } catch (error) {
            if (sending && signal.aborted && timed.reason === signal.reason) sending.phase = "cancelled";
            throw error;
          } finally {
            // 以响应体读完或传输异常为界。之后发生的本地停止不能抹掉上游事实。
            if (sending?.phase === "sent") sending.gate.received();
          }
        },
      },
    };
  }

  function files(result: unknown) {
    if (!object(result) || !Array.isArray(result.files) || !result.files.length) throw new Error("渠道完成但缺少输出引用");
    return result.files.map((entry: unknown) => {
      const url = object(entry) && typeof entry.url === "string" && URL.parse(entry.url);
      if (!url || url.username || url.password || !outputs.has(url.origin) || !["http:", "https:"].includes(url.protocol)) {
        throw new Error("输出链接无效或不属于获准取件的站点");
      }
      // 持久化任务号、文件序号和路径指纹。短期签名只在内存中使用。
      const name = typeof entry.name === "string" ? entry.name : "";
      return { url, ref: hash("sha256", JSON.stringify([url.origin, url.pathname, name])) };
    });
  }

  return {
    origin,
    async submit(input: Prompt, signal: AbortSignal, gate: Sending["gate"]) {
      const sending: Sending = { gate, phase: "preparing" };
      let reply: unknown;
      let id: string | undefined;
      let rejected = false;
      let system = false;
      try {
        try {
          reply = await module.submit(input, site("POST", signal, sending));
        } finally {
          // 渠道返回或抛错后，滞留的异步组包不能再凭旧上下文补发。
          sending.closed = true;
        }
        if (sending.phase === "held") return { kind: "held" } as const;
        if (sending.phase === "cancelled") return { kind: "unknown" } as const;
        // 渠道也可能在读字段时才解包。解析抛错仍须结清当前回包的计数位置。
        if (object(reply)) {
          const kind = reply.kind;
          if (kind === "pending" || kind === "acceptance-unknown") {
            const value = reply.taskId;
            if (taskId(value) && (reply.model === undefined || reply.model === model)) id = value;
          } else if (kind === "rejected") {
            rejected = true;
            system = (sending.status ?? 0) >= 500 || (typeof reply.status === "number" && reply.status >= 500);
          }
        }
      } catch (error) {
        if (sending.phase === "held") return { kind: "held" } as const;
        if (sending.phase === "preparing") return { kind: "invalid" } as const;
        if (sending.phase === "sent") gate.observe({ error }, "unknown");
        return { kind: rejected ? "rejected" : "unknown" } as const;
      }
      if (id) {
        gate.accepted();
        return { kind: "pending", id } as const;
      }
      // 明确未受理不能排除系统故障。分类只影响停发，不改写受理事实。
      gate.observe({ reply }, rejected && !system ? null : "unknown");
      return { kind: rejected ? "rejected" : "unknown" } as const;
    },

    async query(id: string, signal: AbortSignal) {
      // 断连、查无记录、身份不符都不结束在途工作。
      const reply = await module.query({ id, model }, site("GET", signal)).catch(() => null);
      if (object(reply) && reply.taskId === id && (reply.model === undefined || reply.model === model)) {
        if (reply.kind === "failed") return { kind: "failed" } as const;
        if (reply.kind === "completed") {
          try {
            return { kind: "completed", files: files(reply.result) } as const;
          } catch {
            return { kind: "invalid-output" } as const;
          }
        }
      }
      return { kind: "pending" } as const;
    },

    async collect(root: string, url: URL, signal: AbortSignal) {
      const part = join(root, randomUUID() + ".part");
      const blobs = createBlobs(root);
      await mkdir(root, { recursive: true });
      const file = await open(part, "wx", 0o600);
      try {
        const response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), redirect: "error",
        });
        if (response.status !== 200 || !response.body) {
          await response.body?.cancel();
          throw new Error();
        }
        const { sha256, size } = await fingerprint(response.body, file);
        await file.close();
        if (!size) throw new Error();
        return await blobs.put(sha256, createReadStream(part));
      } catch {
        throw new Error("取件未完成，按原任务号补取");
      } finally {
        await file.close();
        await unlink(part);
      }
    },
  };
}

// /queue 的条目与 /history 中的 prompt 共用同一身份格式。缺少关联号不等于关联号损坏。
export function comfyIdentity(row: unknown) {
  if (!Array.isArray(row) || !taskId(row[1])) throw new Error("ComfyUI 原单号无效");
  const extra: unknown = row[3];
  if (extra !== undefined && !object(extra)) throw new Error("ComfyUI 附加信息无效");
  const client = extra?.client_id;
  if (client !== undefined && !taskId(client)) throw new Error("ComfyUI 关联号无效");
  return { id: row[1], client };
}

// 调用方提供受信 workflow 工厂；请求只传生成参数，不接收任意工作流。
export function comfy(workflow: (input: Prompt) => Json, clientId?: string): Channel {
  return {
    async submit(input, ctx) {
      const { ok, status, body } = await ctx.site.request({
        method: "POST", path: "/prompt", body: { prompt: workflow(input), client_id: clientId ?? randomUUID() },
      });
      if (ok && object(body) && taskId(body.prompt_id)) return { kind: "pending", taskId: body.prompt_id };
      const kind = status === 400 && object(body) && body.error && body.prompt_id === undefined ? "rejected" : "acceptance-unknown";
      return { kind, status, body };
    },
    async query({ id }, ctx) {
      const { ok, body } = await ctx.site.request({ method: "GET", path: "/history/" + encodeURIComponent(id) });
      const item = ok && object(body) && body[id];
      if (!object(item) || !object(item.status)) return { kind: "unknown" };
      if (item.prompt !== undefined) {
        const original = comfyIdentity(item.prompt);
        if (original.id !== id || clientId && original.client && original.client !== clientId) return { kind: "unknown" };
      }
      if (item.status.status_str === "error") return { kind: "failed", taskId: id };
      if (item.status.completed !== true) return { kind: "processing", taskId: id };
      if (!object(item.outputs)) return { kind: "completed", taskId: id };
      const files: { url: string; name: string }[] = [];
      for (const node of Object.values(item.outputs)) {
        if (!object(node)) continue;
        for (const group of ["images", "videos", "gifs", "audio", "files"]) {
          const list = node[group];
          if (!Array.isArray(list)) continue;
          for (const entry of list) {
            if (!object(entry) || typeof entry.filename !== "string" || !entry.filename) return { kind: "completed", taskId: id };
            const params = new URLSearchParams({
              filename: entry.filename, subfolder: typeof entry.subfolder === "string" ? entry.subfolder : "",
              type: typeof entry.type === "string" ? entry.type : "output",
            });
            files.push({ url: ctx.origin + "/view?" + params, name: params.toString() });
          }
        }
      }
      return { kind: "completed", taskId: id, result: { files } };
    },
  };
}
