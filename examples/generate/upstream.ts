import { hash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { buffer, json } from "node:stream/consumers";
import { object, type Json } from "../../src/model.ts";

// 只监听系统分配的回环端口。gate 可在收到指定请求后挂起、断连或构造异常回包。
export async function upstream() {
  const calls = { heads: 0, puts: 0, submits: 0, polls: 0, downloads: 0, active: 0, peak: 0 };
  const submissions: unknown[] = [];
  const objects = new Map<string, number>();
  let generation = 1;
  let origin = "";
  type Phase = "head" | "put" | "submit" | "poll" | "download";
  const hooks: { gate?: (phase: Phase, res: ServerResponse, path: string) => Promise<void> } = {};

  async function route(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url!, origin);
    const path = url.pathname;
    function send(status: number, data: Json) {
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    }
    async function stopped(phase: Phase) {
      await hooks.gate?.(phase, res, path);
      return res.destroyed || res.writableEnded;
    }
    const media = /^\/(a|b)\/([a-f0-9]{64})$/.exec(path);
    if (media && req.method === "HEAD") {
      calls.heads++;
      if (await stopped("head")) return;
      res.setHeader("x-upload-generation", generation);
      const size = objects.get(path);
      if (!size) return res.writeHead(404).end();
      return res.writeHead(200, { etag: '"' + media[2] + '"', "content-length": size }).end();
    }
    if (media && req.method === "PUT") {
      calls.puts++;
      const bytes = await buffer(req);
      if (await stopped("put")) return;
      if (hash("sha256", bytes) !== media[2]) return send(400, null);
      if (req.headers["x-upload-generation"] !== String(generation) || objects.has(path)) return send(412, null);
      objects.set(path, bytes.length);
      return send(201, null);
    }
    if (req.method === "POST") {
      calls.active++;
      calls.peak = Math.max(calls.peak, calls.active);
      const id = "job-" + (++calls.submits);
      try {
        const body = await json(req);
        submissions.push(body);
        if (await stopped("submit")) return;
        if (path === "/prompt") return send(200, { prompt_id: id });
        if (!object(body) || req.headers.authorization !== "Bearer synthetic-only") return send(401, null);
        if (path === "/v1/images/generations/async") return send(202, { task_id: id, status: "processing" });
        if (path === "/v2/video_generation") return send(200, { task_id: id });
        return send(404, null);
      } finally {
        calls.active--;
      }
    }
    const query = /^\/(history|v1\/images\/tasks|v2\/query\/video_generation)\/(job-\d+)$/.exec(path);
    if (query) {
      calls.polls++;
      if (await stopped("poll")) return;
      const [, protocol, id] = query;
      const link = origin + "/result/" + id + "?signature=synthetic-ephemeral";
      if (protocol === "history") return send(200, {
        [id]: { status: { completed: true }, outputs: { "3": { images: [{ filename: id }] } } },
      });
      if (req.headers.authorization !== "Bearer synthetic-only") return send(403, null);
      if (protocol === "v1/images/tasks") return send(200, {
        task_id: id, status: "completed", result: { data: [{ url: link }, { url: link.replace("/result/", "/second/") }] },
      });
      return send(200, { task: { id, status: "succeeded", content: { url: link } } });
    }
    if (path === "/view" || /^\/(result|second)\/job-\d+$/.test(path)) {
      calls.downloads++;
      if (await stopped("download")) return;
      const name = path === "/view" ? url.searchParams.get("filename") : path;
      return res.end("synthetic:" + name);
    }
    send(404, null);
  }
  const server = createServer((req, res) => { route(req, res).catch(() => res.destroy()); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("没有回环端口");
  origin = "http://127.0.0.1:" + address.port;
  return {
    origin, calls, hooks, submissions,
    expire() { objects.clear(); generation++; },
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}
