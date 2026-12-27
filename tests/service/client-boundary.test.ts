import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { createServer } from "node:http";
import { registerHooks } from "node:module";
import { Readable } from "node:stream";
import { json, text } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { listen } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

const slots = ["GET", "/slots", "opaque"];
const content = "Notes";
const ref = { sha256: hash("sha256", content), size: Buffer.byteLength(content) };
const blob = "/blobs/" + ref.sha256;

async function receiver(t: TestContext) {
  const { put, path, cleanup } = await projectWorkspace(t);
  const reply: { slots: unknown } = { slots: { count: ["/src"] } };
  const requests: unknown[] = [];
  const server = cleanup.use(createServer(async (req, res) => {
    res.setHeader("X-Just-Run", "1");
    const { method, url = "" } = req;
    if (url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "test", admin: false }));
    }
    if (url === "/slots") {
      requests.push([method, url, req.headers["x-just-run-slots"]]);
      return res.end(JSON.stringify(reply.slots));
    }
    if (url.startsWith("/blobs/")) {
      if (method === "HEAD") {
        requests.push([method, url]);
        return res.writeHead(404).end();
      }
      requests.push([method, url, await text(req)]);
      return res.end(JSON.stringify(ref));
    }
    const [, , id, mode] = url.split("/");
    if (method === "PUT") {
      requests.push([method, url, await json(req)]);
      return res.end(JSON.stringify({ id, status: "queued", items: [{ id: "default", status: "queued" }],
        ...(mode === "held" && { submissionId: "accepted", activation: { status: "held" } }) }));
    }
    requests.push([method, url]);
    res.end(JSON.stringify({ id, status: "done", items: [{ id: "default", status: "done", result: 5 }] }));
  }));
  return {
    connect: await listen(server), reply, put, path,
    expectRequests(...expected: unknown[]) { assert.deepEqual(requests.splice(0), expected); },
  };
}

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

  const { put, path, connect, expectRequests } = await receiver(t);
  const queued = { id: "notes", status: "queued", items: [{ id: "default", status: "queued" }] };
  const done = { id: "notes", status: "done", items: [{ id: "default", status: "done", result: 5 }] };
  const config = await put("service.json", { listen: connect });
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
  expectRequests(["PUT", "/jobs/notes", request], ["GET", "/jobs/notes"]);

  const known = { defs: { note: ref }, run: { $count: { src: { $ref: "#/defs/note" } } } };
  await client.submit("known", structuredClone(known));
  expectRequests(["PUT", "/jobs/known", known]);
  await client.submit("ready", known, path);
  expectRequests(slots, ["PUT", "/jobs/ready", { run: { $count: { src: ref } } }]);

  await put("note.txt", content);
  const label = { $file: "note.txt" };
  await client.submit("file", { run: { $count: { src: { ...label }, label: { ...label } } } }, path);
  expectRequests(slots, ["HEAD", blob], ["PUT", blob, content],
    ["PUT", "/jobs/file", { run: { $count: { src: ref, label } } }]);
});

test("按地址提交也由调用方授权；槽外、opaque 和变体覆盖的输入不占用 stdin", async t => {
  const { connect, path, reply, expectRequests } = await receiver(t);
  const { openClient } = await import("../../plugins/service/client.ts");
  const client = await openClient({ connect });
  let opens = 0;
  const stdin = { open() { opens++; return Readable.from([content]); } };
  const src = { $file: "-" };
  const literal = { run: { $count: { label: src } } };
  const local = { run: { $count: { src } } };
  await client.submit("literal", structuredClone(literal), undefined, { stdin });
  expectRequests(slots, ["PUT", "/jobs/literal", literal]);
  // 命中候选就进入准备流程，即使未授权、最终也没有附件，仍须校验调度。
  await assert.rejects(client.submit("policy", { ...literal, schedule: { priority: 0 } }),
    { submission: "rejected", message: /schedule.*priority/ });
  expectRequests(slots);
  await assert.rejects(client.submit("denied", local, undefined, { stdin }),
    { submission: "rejected", message: /src.*授权/ });
  expectRequests(slots);

  const raw = { src, ref: { $ref: "#/missing" } };
  reply.slots = { count: { slots: ["/src"], opaque: ["/raw"] } };
  await client.submit("variant", { run: { $count: { raw, src } }, variants: { one: { src: 1 } } }, path, { stdin });
  expectRequests(slots, ["PUT", "/jobs/variant", { tasks: [{ id: "one", run: { $count: { raw, src: 1 } } }] }]);
  assert.equal(opens, 0);
  await client.submitHeld("later", local, path, { stdin });
  assert.equal(opens, 1);
  expectRequests(slots, ["HEAD", blob], ["PUT", blob, content],
    ["PUT", "/jobs/later/held", { run: { $count: { src: ref } } }]);
});

test("两端遇到重叠槽只认子声明；坏槽表和缺绑定仅前者带 HTTP 状态", async t => {
  const { connect, reply, expectRequests } = await receiver(t);
  const { openClient } = await import("../../plugins/service/client.ts");
  const { openRemote } = await import("../../plugins/service/remote.ts");
  const request = { run: { $count: { via: { $inner: { src: { $file: "a" } } } } } };
  const mixed = { run: { $count: { via: { $inner: { src: { $file: "sample", label: 3 } } } } } };
  const count = ["/via/$inner/src", "/via"];
  for (const client of [await openRemote({ connect }), await openClient({ connect })]) {
    for (const paths of [count, count.toReversed()]) {
      reply.slots = { count: paths, inner: [] };
      await client.submit("mixed", structuredClone(mixed));
      expectRequests(slots, ["PUT", "/jobs/mixed", mixed]);
    }
    reply.slots = { count, inner: [] };
    await client.submit("data", structuredClone(request));
    expectRequests(slots, ["PUT", "/jobs/data", request]);
    reply.slots = { count, inner: ["/src"] };
    await assert.rejects(client.submit("malformed", mixed), { submission: "rejected", message: /src.*单键/ });
    expectRequests(slots);
    await assert.rejects(client.submit("local", request),
      { submission: "rejected", message: /default.*via.*inner.*src.*授权/ });
    expectRequests(slots);
    reply.slots = { count, inner: { slots: [], opaque: ["/bad~2"] } };
    await assert.rejects(client.submit("bad", request),
      { id: "bad", submission: "rejected", statusCode: 200, message: /inner.*opaque/ });
    expectRequests(slots);
    reply.slots = { count };
    await assert.rejects(client.submit("missing", request), error =>
      error instanceof Error && !("statusCode" in error) && "submission" in error &&
      error.submission === "rejected" && /inner.*未绑定/.test(error.message));
    expectRequests(slots);
  }
});
