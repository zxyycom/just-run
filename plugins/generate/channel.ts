import { hash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { createBlobs, fingerprint } from "../../src/blobs.ts";
import { object, type Json } from "../../src/model.ts";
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
  const { module, model, apiKey, timeoutMs = 60_000 } = options;
  const base = new URL(publicUrl(options.origin));
  if (base.pathname !== "/") throw new Error("渠道 origin 只能包含协议、域名及端口");
  const origin = base.origin;
  const outputs = new Set([origin, ...(options.outputOrigins ?? []).map(item => new URL(publicUrl(item)).origin)]);
  const key = Symbol("apiKey");

  function site(method: "POST" | "GET", signal: AbortSignal, beforeSend: () => void): Site {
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
          if (url.origin !== origin || url.username || url.password || spec.method !== method || used) {
            throw new Error("渠道请求与绑定的站点或阶段不符");
          }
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
          used = true;
          beforeSend();
          const response = await fetch(url, { method, headers, body, signal: timed, redirect: "error" });
          return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) };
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
    async submit(input: Prompt, signal: AbortSignal) {
      let sent = false;
      try {
        const reply = await module.submit(input, site("POST", signal, () => { sent = true; }));
        if (object(reply)) {
          if (reply.kind === "rejected") return { kind: "rejected" } as const;
          if ((reply.kind === "pending" || reply.kind === "acceptance-unknown") && taskId(reply.taskId)
            && (reply.model === undefined || reply.model === model)) {
            return { kind: "pending", id: reply.taskId } as const;
          }
        }
      } catch {
        if (!sent) return { kind: "invalid" } as const;
      }
      return { kind: "unknown" } as const;
    },

    async query(id: string, signal: AbortSignal) {
      // 断连、查无记录、身份不符都不结束在途工作。
      const reply = await module.query({ id, model }, site("GET", signal, () => {})).catch(() => null);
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

// 调用方提供受信 workflow 工厂；请求只传生成参数，不接收任意工作流。
export function comfy(workflow: (input: Prompt) => Json): Channel {
  return {
    async submit(input, ctx) {
      const { ok, status, body } = await ctx.site.request({
        method: "POST", path: "/prompt", body: { prompt: workflow(input), client_id: randomUUID() },
      });
      if (ok && object(body) && taskId(body.prompt_id)) return { kind: "pending", taskId: body.prompt_id };
      return status === 400 && object(body) && body.error ? { kind: "rejected" } : { kind: "acceptance-unknown" };
    },
    async query({ id }, ctx) {
      const { ok, body } = await ctx.site.request({ method: "GET", path: "/history/" + encodeURIComponent(id) });
      const item = ok && object(body) && body[id];
      if (!object(item) || !object(item.status)) return { kind: "unknown" };
      if (item.status.status_str === "error") return { kind: "failed", taskId: id };
      if (item.status.completed !== true || !object(item.outputs)) return { kind: "processing", taskId: id };
      const files: { url: string; name: string }[] = [];
      for (const node of Object.values(item.outputs)) {
        if (!object(node)) continue;
        for (const group of ["images", "videos", "gifs", "audio", "files"]) {
          const list = node[group];
          if (!Array.isArray(list)) continue;
          for (const entry of list) {
            if (!object(entry) || typeof entry.filename !== "string") throw new Error("ComfyUI 输出缺少文件名");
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
