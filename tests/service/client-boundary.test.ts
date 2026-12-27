import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { Readable } from "node:stream";
import { buffer, json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import type { Json } from "@just-run/contracts/values";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

const slots = ["GET", "/slots", "opaque"];
const content = Buffer.from([0, 255, 1]);
const ref = { sha256: hash("sha256", content), size: content.length };
const blob = "/blobs/" + ref.sha256;

async function receiver(t: TestContext) {
  const { file, put, path, cleanup } = await projectWorkspace(t);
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
    if (url.startsWith("/blobs/")) {
      if (method === "HEAD") {
        requests.push([method, url]);
        return res.writeHead(404).end();
      }
      requests.push([method, url, await buffer(req)]);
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
  });
  return {
    connect, reply, file, put, path,
    expectRequests(...expected: unknown[]) { assert.deepEqual(requests.splice(0), expected); },
  };
}

test("普通提交、续查和无调度附件不加载执行层或内核；普通请求的引用和调度交给服务", async t => {
  const excluded = ["../../plugins/execution/", "../../vendor/scheduler-core/"]
    .map(path => new URL(path, import.meta.url).href);
  const inputs = new URL("../../plugins/inputs/", import.meta.url).href;
  let preparing = false;
  const loaded: string[] = [];
  const hooks = registerHooks({
    load(url, context, next) {
      if (excluded.some(prefix => url.startsWith(prefix)) || (!preparing && url.startsWith(inputs))) loaded.push(url);
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { openClient } = await import("../../plugins/service/client.ts");

  const { file, put, path, connect, expectRequests } = await receiver(t);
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
  const label = { $file: "note.bin" };
  const attachment = { run: { $count: { src: label, label } } };
  await assert.rejects(client.submit("local", structuredClone(attachment)),
    { id: "local", submission: "rejected", message: /src.*授权/ });
  expectRequests(slots);
  assert.deepEqual(loaded, [], "按值查槽不应加载附件交接实现");

  preparing = true;
  await client.submit("ready", known, path);
  expectRequests(slots, ["PUT", "/jobs/ready", { run: { $count: { src: ref } } }]);

  await writeFile(file("note.bin"), content);
  await client.submit("file", structuredClone(attachment), path);
  expectRequests(slots, ["HEAD", blob], ["PUT", blob, content],
    ["PUT", "/jobs/file", { run: { $count: { src: ref, label } } }]);
  assert.deepEqual(loaded, [], "普通客户端不应加载执行层或内核");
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
  const variant = { run: { $count: { raw, src } }, variants: { one: { src: { id: 1 } } } };
  await client.submit("variant", structuredClone(variant), path, { stdin });
  expectRequests(slots, ["PUT", "/jobs/variant", { tasks: [{ id: "one", run: { $count: { raw, src: { id: 1 } } } }] }]);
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
  const remote = await openRemote({ connect });
  const service = await openClient({ connect });
  // 分别走按值查槽与带解析选项的附件预检，不能让两个入口都只测到默认路径。
  for (const submit of [
    (id: string, value: Json) => remote.submit(id, value),
    (id: string, value: Json) => service.submit(id, value, undefined, { signal: t.signal }),
  ]) {
    for (const paths of [count, count.toReversed()]) {
      reply.slots = { count: paths, inner: [] };
      await submit("mixed", structuredClone(mixed));
      expectRequests(slots, ["PUT", "/jobs/mixed", mixed]);
    }
    reply.slots = { count, inner: [] };
    await submit("data", structuredClone(request));
    expectRequests(slots, ["PUT", "/jobs/data", request]);
    reply.slots = { count, inner: ["/src"] };
    await assert.rejects(submit("malformed", mixed), { submission: "rejected", message: /src.*单键/ });
    expectRequests(slots);
    await assert.rejects(submit("local", request),
      { submission: "rejected", message: /default.*via.*inner.*src.*授权/ });
    expectRequests(slots);
    reply.slots = { count, inner: { slots: [], opaque: ["/bad~2"] } };
    await assert.rejects(submit("bad", request),
      { id: "bad", submission: "rejected", statusCode: 200, message: /inner.*opaque/ });
    expectRequests(slots);
    reply.slots = { count };
    await assert.rejects(submit("missing", request), error =>
      error instanceof Error && !("statusCode" in error) && "id" in error && error.id === "missing" &&
      "submission" in error && error.submission === "rejected" && /inner.*未绑定/.test(error.message));
    expectRequests(slots);
  }
});
