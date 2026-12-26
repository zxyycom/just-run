import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { json, text } from "node:stream/consumers";
import { test } from "node:test";
import { listen } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("普通提交、续查和无调度附件不加载执行层或内核；普通请求的引用和调度交给服务", async t => {
  const excluded = ["../../plugins/execution/", "../../vendor/scheduler-core/"]
    .map(path => new URL(path, import.meta.url).href);
  const hooks = registerHooks({
    load(url, context, next) {
      if (excluded.some(prefix => url.startsWith(prefix))) throw new Error("服务客户端加载了 " + url);
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { openClient } = await import("../../plugins/service/client.ts");

  const { put, path } = await projectWorkspace(t);
  const content = "Notes";
  const ref = { sha256: hash("sha256", content), size: Buffer.byteLength(content) };
  const queued = { id: "notes", status: "queued", items: [{ id: "default", status: "queued" }] };
  const done = { id: "notes", status: "done", items: [{ id: "default", status: "done", result: 5 }] };
  const uploads: unknown[] = [];
  await using server = createServer(async (req, res) => {
    res.setHeader("X-Just-Run", "1");
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "test", admin: false }));
    }
    if (req.url === "/slots") return res.end(JSON.stringify({ count: ["/src"] }));
    if (req.url === "/blobs/" + ref.sha256) {
      if (req.method === "HEAD") return res.writeHead(404).end();
      uploads.push(await text(req));
      return res.end(JSON.stringify(ref));
    }
    if (req.method === "PUT") uploads.push(await json(req));
    if (req.url === "/jobs/file") return res.end(JSON.stringify({ ...queued, id: "file" }));
    if (req.url !== "/jobs/notes") return res.writeHead(404).end();
    res.end(JSON.stringify(req.method === "PUT" ? queued : done));
  });
  const config = await put("service.json", { listen: await listen(server) });
  const client = await openClient({ config });
  const request = {
    defs: { note: { text: "  Notes  " } },
    run: { $count: { $ref: "#/defs/note" } },
    schedule: { limits: { cpu: 1 } },
  };
  await assert.rejects(client.submit("bad", { ...request, scheduler: {} }),
    { id: "bad", submission: "rejected", message: /\/scheduler/ });
  await assert.rejects(client.submit("bad", { run: { $count: NaN } }),
    { id: "bad", submission: "rejected", message: /\/run\/\$count.*JSON/ });
  assert.deepEqual(await client.submit("notes", structuredClone(request)), queued);
  assert.deepEqual(await client.query("notes"), done);
  await put("note.txt", content);
  await client.submit("file", { run: { $count: { src: { $file: "note.txt" } } } }, path);
  assert.deepEqual(uploads, [request, content, { run: { $count: { src: ref } } }]);
});
