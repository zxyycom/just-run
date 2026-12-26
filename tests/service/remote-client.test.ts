import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, join } from "node:path";
import { json } from "node:stream/consumers";
import { test } from "node:test";
import { promisify } from "node:util";
import { listen } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("移走服务端、实例启动与执行层后仍能按地址提交、等结果和查原单", async t => {
  const { path, home, file, put } = await projectWorkspace(t);
  await put("package.json", { private: true, type: "module" });
  const plugins = join(import.meta.dirname, "../../plugins");
  await mkdir(file("node_modules/@just-run"), { recursive: true });
  for (const [name, dependency] of [["contracts", "ajv"], ["dsl", "yaml"]]) {
    const source = await realpath(join(plugins, name, "node_modules", dependency));
    await symlink(source, file("node_modules/" + dependency), "junction");
  }
  // 只借用第三方包。JR 链接全部指向副本，不提供 vendor、实例配置或附件实现。
  for (const name of ["contracts", "dsl", "runtime", "service"]) {
    const target = file("plugins/" + name);
    await cp(join(plugins, name), target, {
      recursive: true,
      filter: item => !["node_modules", "benchmarks", "consumer", "examples", "host", "state",
        "instances.ts", "client.ts", "server.ts", "child.ts"].includes(basename(item)),
    });
    await symlink(target, file("node_modules/@just-run/" + name), "junction");
  }

  const submitted: unknown[] = [];
  await using server = createServer(async (req, res) => {
    res.setHeader("X-Just-Run", "1");
    res.setHeader("X-Just-Run-Instance", "desk");
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "desk", admin: false, executionControl: 1 }));
    }
    if (req.url === "/slots") return res.end(JSON.stringify({ count: ["/from"] }));
    const id = req.url?.slice("/jobs/".length);
    const put = req.method === "PUT";
    if (put) {
      submitted.push([id, await json(req)]);
      if (id === "lost") return res.destroy();
    }
    const executionId = id === "changed" && !put ? "other" : "original";
    const status = put ? "queued" : "done";
    res.end(JSON.stringify({
      id, submissionId: "accepted-" + id, status,
      items: [{ id: "default", action: "count", taskId: "task", executionId, status, ...(!put && { result: 5 }) }],
    }));
  });
  const address = await listen(server);
  const source = await put("consumer.mjs", `
    import assert from "node:assert/strict";
    import { openRemote } from "@just-run/service/remote";
    import { connectService, ServiceError } from "@just-run/runtime/remote";
    import { connectService as combined } from "@just-run/runtime/service";
    const connect = process.argv[2];
    await assert.rejects(connectService({ instance: "desk" }), /connect/);
    await assert.rejects(openRemote({ connect, start: true }), /connect/);
    const client = await connectService({ connect });
    const other = await combined(connect);
    try {
      assert.equal(client.instance, "desk");
      assert.equal(await client.call("count", "hello", { id: "ok" }), 5);
      await assert.rejects(client.call("count", "hello", { id: "changed" }),
        { stage: "wait", status: "interrupted", message: /执行身份/ });
      await assert.rejects(client.submit("count", "hello", { id: "lost" }), error =>
        error instanceof ServiceError && error.id === "lost" && error.stage === "submit" && error.status === "unknown");
      const receipt = await other.query("lost");
      assert.equal(receipt.submissionId, "accepted-lost");
      assert.equal(receipt.items[0].executionId, "original");
      await assert.rejects(client.submit("count", { from: { $file: "private" } }, { id: "denied" }),
        { stage: "submit", status: "rejected", message: /授权/ });
      const raw = await openRemote({ connect });
      await raw.submit("data", { run: { $count: { literal: { $file: "data" } } }, schedule: { limits: { cpu: 1 } } });
    } finally {
      await Promise.all([client.close(), other.close()]);
    }
  `);
  await promisify(execFile)(process.execPath, ["--no-global-search-paths", source, address], {
    cwd: path, env: { HOME: home, USERPROFILE: home, JR_HOME: file("jr"), SystemRoot: process.env.SystemRoot },
    windowsHide: true, timeout: 15_000,
  });
  const job = { run: { $count: "hello" } };
  assert.deepEqual(submitted, [
    ["ok", job], ["changed", job], ["lost", job],
    ["data", { run: { $count: { literal: { $file: "data" } } }, schedule: { limits: { cpu: 1 } } }],
  ]);
});
