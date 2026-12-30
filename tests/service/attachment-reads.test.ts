import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import { test, type TestContext } from "node:test";
import { serve } from "../../plugins/service/server.ts";
import { loopback } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

const bytes = Buffer.from([0, 255, 1]);
const digest = hash("sha256", bytes);

async function attachment(t: TestContext) {
  const { file, path, put, cleanup } = await projectWorkspace(t);
  const listen = await loopback();
  const server = await serve(await put("service.json", { listen, state: "jobs.json" }));
  cleanup.defer(async () => {
    try { await server.close(); } finally { await server.closed; }
  });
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

test("打开后校验中断不能判成缺件，HEAD 和 GET 返回 5xx，不泄露路径或遗留句柄", async t => {
  const { target, request, cleanup } = await attachment(t);
  await fs.writeFile(target, bytes);
  const open = fs.open;
  const handles: FileHandle[] = [];
  const stub = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    if (args[0] !== target) return open(...args);
    const file = cleanup.use(await open(...args));
    // 同为 ENOENT，只有定位或打开时才能判缺件。
    t.mock.method(file, "read", async () => {
      handles.push(file);
      throw Object.assign(new Error(target), { code: "ENOENT" });
    });
    return file;
  });
  cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  for (const method of ["HEAD", "GET"] as const) {
    const status = await request(method);
    assert(handles.length, method + " 未命中校验故障");
    assert(status >= 500 && status < 600, method + " 返回了 " + status);
    for (const file of handles.splice(0)) assert.equal(file.fd, -1, method + " 失败后句柄仍打开");
  }
});
