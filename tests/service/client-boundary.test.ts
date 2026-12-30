import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { buffer, json } from "node:stream/consumers";
import { test } from "node:test";
import { openClient } from "../../plugins/service/client.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

const slots = ["GET", "/slots", "opaque"];
const content = Buffer.from([0, 255, 1]);
const ref = { sha256: hash("sha256", content), size: content.length };
const blob = "/blobs/" + ref.sha256;

async function receiver(cleanup: AsyncDisposableStack, headStatus = 404) {
  const reply: { slots: unknown } = { slots: { count: ["/src"] } };
  const requests: unknown[] = [];
  const connect = await clientEndpoint(cleanup, async (req, res) => {
    const { method, url = "" } = req;
    if (url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "test", admin: false }));
    }
    if (url === "/slots") {
      requests.push([method, url, req.headers["x-just-run-slots"]]);
      return res.end(JSON.stringify(reply.slots));
    }
    if (method === "HEAD") {
      requests.push([method, url]);
      return res.writeHead(headStatus).end();
    }
    if (url.startsWith("/blobs/")) {
      requests.push([method, url, await buffer(req)]);
      return res.end(JSON.stringify(ref));
    }
    requests.push([method, url, await json(req)]);
    const [, , id, mode] = url.split("/");
    res.end(JSON.stringify({
      id, status: "queued", items: [{ id: "default", status: "queued" }],
      ...(mode === "held" && { submissionId: "accepted", activation: { status: "held" } }),
    }));
  });
  return { connect, reply, requests };
}

test("非 JSON 值不得发单；已有内容引用和调度原样提交，不查槽或补传", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { connect, requests } = await receiver(cleanup);
  const client = await openClient({ connect });
  await assert.rejects(client.submit("bad", { run: { $count: NaN } }), { submission: "rejected", message: /JSON/ });
  const request = {
    defs: { note: ref }, run: { $count: { src: { $ref: "#/defs/note" } } }, schedule: { limits: { cpu: 1 } },
  };
  assert.equal((await client.submit("known", structuredClone(request))).status, "queued");
  assert.deepEqual(requests, [["PUT", "/jobs/known", request]]);
});

test("未授权、opaque 或被覆盖的输入不读 stdin；获准后只交接槽内的文件", async t => {
  const { path, cleanup } = await projectWorkspace(t);
  const { connect, reply, requests } = await receiver(cleanup);
  const client = await openClient({ connect });
  let opens = 0;
  const stdin = { open() { opens++; return Readable.from([content]); } };
  const src = { $file: "-" };
  const local = { run: { $count: { src, label: src } } };
  await assert.rejects(client.submit("denied", local, undefined, { stdin }),
    { submission: "rejected", message: /src.*授权/ });

  const raw = { src, ref: { $ref: "#/missing" } };
  reply.slots = { count: { slots: ["/src"], opaque: ["/raw"] } };
  const variant = { run: { $count: { raw, src } }, variants: { one: { src: { id: 1 } } } };
  await client.submit("variant", structuredClone(variant), path, { stdin });
  assert.equal(opens, 0);
  await client.submitHeld("later", structuredClone(local), path, { stdin });
  assert.equal(opens, 1);
  assert.deepEqual(requests, [
    slots, slots, ["PUT", "/jobs/variant", { tasks: [{ id: "one", run: { $count: { raw, src: { id: 1 } } } }] }],
    slots, ["HEAD", blob], ["PUT", blob, content],
    ["PUT", "/jobs/later/held", { run: { $count: { src: ref, label: src } } }],
  ]);
});

test("父槽不能先解释子调用内的数据，子槽命中或无法确认时不发单", async () => {
  await using cleanup = new AsyncDisposableStack();
  const { connect, reply, requests } = await receiver(cleanup);
  const client = await openClient({ connect });
  const count = ["/via/$inner/src", "/via"];
  const mixed = { run: { $count: { via: { $inner: { src: { $file: "sample", label: 3 } } } } } };
  const request = { run: { $count: { via: { $inner: { src: { $file: "a" } } } } } };
  reply.slots = { count, inner: [] };
  await client.submit("mixed", structuredClone(mixed));
  reply.slots = { count, inner: ["/src"] };
  await assert.rejects(client.submit("local", request), { submission: "rejected", message: /inner.*src.*授权/ });
  reply.slots = { count };
  await assert.rejects(client.submit("missing", request), { submission: "rejected", message: /inner.*未绑定/ });
  reply.slots = { count, inner: { slots: [], opaque: ["/bad~2"] } };
  await assert.rejects(client.submit("bad", request), { submission: "rejected", statusCode: 200, message: /opaque/ });
  assert.deepEqual(requests, [slots, ["PUT", "/jobs/mixed", mixed], slots, slots, slots]);
});

test("附件 HEAD 返回 500 时客户端停止提交，不补传也不发单", async t => {
  const { file, path, cleanup } = await projectWorkspace(t);
  await writeFile(file("input.bin"), content);
  const { connect, requests } = await receiver(cleanup, 500);
  const client = await openClient({ connect, signal: AbortSignal.timeout(5000) });
  const request = { run: { $count: { src: { $file: "input.bin" } } } };
  await assert.rejects(client.submit("read-failure", request, path), { submission: "rejected" });
  assert.deepEqual(requests, [slots, ["HEAD", blob]]);
});
