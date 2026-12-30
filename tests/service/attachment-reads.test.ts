import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { test, type TestContext } from "node:test";
import { openClient } from "../../plugins/service/client.ts";
import { serve } from "../../plugins/service/server.ts";
import { loopback } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

const bytes = Buffer.from([0, 255, 1]);
const digest = hash("sha256", bytes);

async function attachment(t: TestContext) {
  const { file, path, put, cleanup } = await projectWorkspace(t);
  const listen = await loopback();
  const server = await serve(await put("service.json", { listen, state: "jobs.json" }));
  cleanup.defer(async () => { await server.close(); await server.closed; });
  await fs.mkdir(file("blobs"), { recursive: true });
  const target = file("blobs/" + digest);
  const url = "http://" + listen + "/blobs/" + digest;

  async function request(method: "HEAD" | "GET" | "PUT") {
    const response = await fetch(url, {
      method, body: method === "PUT" ? bytes : undefined, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    const body = Buffer.from(await response.arrayBuffer());
    if (response.status >= 400) {
      const message = [...response.headers.values(), body.toString()].join("\n");
      assert(!message.includes(basename(path)), method + " 错误响应泄露了存储路径");
    }
    if (method === "GET" && response.status === 200) assert.deepEqual(body, bytes);
    return response.status;
  }

  async function reads() {
    return [await request("HEAD"), await request("GET")];
  }

  return { target, request, reads, cleanup };
}

for (const state of ["缺件", "等长损坏"]) {
  test(state + "时 HEAD 和 GET 均为 404，按原摘要补件后均为 200 且字节一致", async t => {
    const { target, request, reads } = await attachment(t);
    if (state === "等长损坏") await fs.writeFile(target, Buffer.alloc(bytes.length));
    assert.deepEqual(await reads(), [404, 404]);
    assert.equal(await request("PUT"), 200);
    assert.deepEqual(await reads(), [200, 200]);
  });
}

test("摘要路径被目录占用时 HEAD 和 GET 均为 5xx，不能提示补件", async t => {
  const { target, reads } = await attachment(t);
  await fs.mkdir(target);
  const statuses = await reads();
  assert(statuses.every(status => status >= 500 && status < 600), "HEAD、GET 返回了 " + statuses);
});

for (const [stage, code, methods] of [
  ["打开", "EACCES", ["HEAD", "GET"]],
  ["校验读取", "ENOENT", ["HEAD", "GET"]],
  ["创建下载流", "EIO", ["GET"]],
] as const) {
  test(stage + "失败（" + code + "）时 " + methods.join("/") + " 返回 5xx，不泄露路径或遗留句柄", async t => {
    const { target, request, cleanup } = await attachment(t);
    await fs.writeFile(target, bytes);
    const open = fs.open;
    const handles: FileHandle[] = [];
    let hit = false;
    function fail(): never {
      hit = true;
      throw Object.assign(new Error(code + ": " + target), { code });
    }
    const stub = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
      if (args[0] !== target) return open(...args);
      if (stage === "打开") fail();
      const file = cleanup.use(await open(...args));
      handles.push(file);
      if (stage === "校验读取") {
        // 同为 ENOENT，只有定位或打开时才能判缺件，校验没读完不能补件。
        t.mock.method(file, "read", async () => fail());
      } else {
        // 保留首次校验流，只让同一句柄上的下载流在移交前创建失败。
        t.mock.method(file, "createReadStream").mock.mockImplementationOnce(fail, 1);
      }
      return file;
    });
    cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
    syncBuiltinESMExports();

    for (const method of methods) {
      hit = false;
      const status = await request(method);
      assert(hit, method + " 未命中故障");
      assert(status >= 500 && status < 600, method + " 返回了 " + status);
      for (const file of handles.splice(0)) assert.equal(file.fd, -1, method + " 失败后句柄仍打开");
    }
  });
}

test("附件 HEAD 返回 500 时客户端停止提交，不补传也不发单", async t => {
  const { file, path, cleanup } = await projectWorkspace(t);
  await fs.writeFile(file("input.bin"), bytes);
  const requests: string[] = [];
  const connect = await clientEndpoint(cleanup, async (req, res) => {
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "test", admin: false }));
    }
    if (req.url === "/slots") return res.end(JSON.stringify({ show: ["/src"] }));
    requests.push(req.method + " " + req.url);
    res.writeHead(500).end();
  });
  const client = await openClient({ connect, signal: AbortSignal.timeout(5000) });
  const request = { run: { $show: { src: { $file: "input.bin" } } } };
  await assert.rejects(client.submit("read-failure", request, path), { submission: "rejected" });
  assert.deepEqual(requests, ["HEAD /blobs/" + digest]);
});
