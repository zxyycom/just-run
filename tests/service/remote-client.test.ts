import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { listen } from "../support/loopback.ts";
import { projectWorkspace } from "../support/workspace.ts";

const plugins = join(import.meta.dirname, "../../plugins");

async function consumer(t: TestContext, allowed: string[]) {
  const { path, home, file, put } = await projectWorkspace(t);
  await put("app/package.json", { private: true, type: "module" });
  async function link(dir: string, id: string, source: string) {
    const dest = join(dir, "node_modules", id);
    await mkdir(dirname(dest), { recursive: true });
    await symlink(source, dest, "junction");
  }
  // 从选定入口遍历生产清单，不复制父包。每个 JR 包只解析自己声明的依赖。
  const copies = new Map<string, string>();
  async function restore(source: string, name: string): Promise<string> {
    const pkg = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
    assert.equal(pkg.name, name);
    const prior = copies.get(name);
    if (prior) return prior;
    const target = file("packages/" + basename(name));
    copies.set(name, target);
    await cp(source, target, { recursive: true, filter: item => basename(item) !== "node_modules" });
    for (const id of Object.keys(pkg.peerDependencies ?? {})) {
      assert.equal(pkg.peerDependenciesMeta?.[id]?.optional, true, name + " 要求安装 " + id);
    }
    for (const [id, ref] of Object.entries({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      assert(allowed.includes(id), name + " 多出生产依赖 " + id);
      assert(typeof ref === "string");
      if (id.startsWith("@just-run/")) assert(ref.startsWith("link:"));
      const dependency = ref.startsWith("link:") ? await restore(resolve(source, ref.slice(5)), id)
        : await realpath(join(source, "node_modules", id));
      await link(target, id, dependency);
    }
    return target;
  }
  async function run(name: string, code: string, ...args: string[]) {
    const source = await put("app/" + name + ".mjs", 'import assert from "node:assert/strict";\n' + code);
    await promisify(execFile)(process.execPath, ["--no-global-search-paths", source, ...args], {
      cwd: path, env: { HOME: home, USERPROFILE: home, JR_HOME: file("jr"), SystemRoot: process.env.SystemRoot },
      windowsHide: true, timeout: 15_000,
    });
  }
  return { file, put, link, restore, run };
}

test("只按 Inputs 生产依赖读请求和交接附件，不需要网络客户端或执行器", async t => {
  const { file, put, link, restore, run } = await consumer(t,
    ["@just-run/contracts", "@just-run/dsl", "@just-run/paths", "yaml"]);
  await link(file("app"), "@just-run/inputs", await restore(join(plugins, "inputs"), "@just-run/inputs"));
  await put("jobs/request.json", { run: { $show: { src: { $file: "a" } } } });
  await put("jobs/a", "abc");
  await run("inputs", `
    import { readInvocation } from "@just-run/inputs/invocation";
    import { prepareInputs, InvalidSlots } from "@just-run/inputs";
    import { hash } from "node:crypto";
    const { request, base } = await readInvocation("jobs/request.json");
    const sent = [];
    const upload = async digest => { sent.push(digest); };
    await assert.rejects(prepareInputs(request, { show: 1 }, upload, base), InvalidSlots);
    const ready = await prepareInputs(request, { show: ["/src"] }, upload, base);
    const sha256 = hash("sha256", "abc");
    assert.deepEqual(sent, [sha256]);
    assert.deepEqual(ready, { run: { $show: { src: { sha256, size: 3 } } } });
  `);
});

test("只按 Remote 生产依赖提交和查单；Runtime 按地址调用也不需要 Service", async t => {
  const { file, link, restore, run } = await consumer(t,
    ["@just-run/contracts", "@just-run/schema", "@just-run/dsl", "ajv", "yaml"]);
  const remote = await restore(join(plugins, "service/remote"), "@just-run/remote");
  await link(file("app"), "@just-run/remote", remote);

  const requests: unknown[] = [];
  await using server = createServer(async (req, res) => {
    res.setHeader("X-Just-Run", "1");
    res.setHeader("X-Just-Run-Instance", "desk");
    if (req.url === "/health") {
      return res.end(JSON.stringify({ service: "just-run", version: 1, instance: "desk", admin: false, executionControl: 1 }));
    }
    if (req.url === "/slots") {
      requests.push([req.method, req.url, req.headers["x-just-run-slots"]]);
      return res.end(JSON.stringify({ count: ["/from"], show: ["/src"] }));
    }
    if (req.url?.startsWith("/blobs/")) {
      requests.push([req.method, req.url]);
      return res.writeHead(404).end();
    }
    const id = req.url?.slice("/jobs/".length);
    const put = req.method === "PUT";
    if (put) {
      requests.push([id, await json(req)]);
      if (id === "lost") return res.destroy();
    }
    const executionId = id === "changed" && !put ? "other" : "original";
    const status = put ? "queued" : "done";
    const result = !put && id !== "missing" ? 5 : undefined;
    res.end(JSON.stringify({
      id, submissionId: "accepted-" + id, status,
      items: [{ id: "default", action: "count", taskId: "task", executionId, status, result }],
    }));
  });
  const address = await listen(server);
  await run("direct", `
    import { openRemote } from "@just-run/remote";
    const connect = process.argv[2];
    await assert.rejects(openRemote({ connect, start: true }), /connect/);
    const raw = await openRemote({ connect });
    const queued = await raw.submit("data", {
      defs: { label: { $file: "data" } },
      run: { $count: { literal: { $ref: "#/defs/label" } } }, schedule: { limits: { cpu: 1 } },
    });
    assert.equal(queued.status, "queued");
    assert.equal((await raw.wait(queued)).items[0].result, 5);
    await assert.rejects(raw.query("missing"), /回执不完整/);
    // 调度字段也是文档内引用的目标。只检查展开后的任务，不解释调度策略。
    const run = { $show: { label: { $file: "data" }, src: { $ref: "#/schedule/limits/cpu" } } };
    await raw.submit("ref", { run, schedule: { limits: { cpu: 1 } } });
    await assert.rejects(raw.submit("local", { run, schedule: { limits: { cpu: { $file: "sample" } } } }),
      { submission: "rejected", message: /src.*授权/ });
    for (const id of ["eagle", "library"]) {
      const request = { run: { $count: { from: { ["$" + id]: "one" } } } };
      await assert.rejects(raw.submit(id, request), { id, submission: "rejected", message: /from.*授权/ });
    }
  `, address);
  const slots = ["GET", "/slots", "opaque"];
  assert.deepEqual(requests.splice(0), [
    slots, ["data", {
      defs: { label: { $file: "data" } },
      run: { $count: { literal: { $ref: "#/defs/label" } } }, schedule: { limits: { cpu: 1 } },
    }],
    slots, ["ref", {
      run: { $show: { label: { $file: "data" }, src: { $ref: "#/schedule/limits/cpu" } } },
      schedule: { limits: { cpu: 1 } },
    }],
    slots, // 引用把本地输入带入槽内，不得发单。
    slots, slots, // eagle、library 分别查槽，不能补件或发单。
  ]);

  // 第二个调用方只装配 Runtime 的地址入口；不提供 Service 或本地执行实现。
  const runtime = file("packages/runtime");
  await cp(join(plugins, "runtime"), runtime, {
    recursive: true, filter: item => !["node_modules", "benchmarks", "consumer", "examples"].includes(basename(item)),
  });
  const pkg = JSON.parse(await readFile(join(runtime, "package.json"), "utf8"));
  for (const id of ["@just-run/contracts", "@just-run/remote"]) {
    const ref = pkg.dependencies?.[id] ?? pkg.optionalDependencies?.[id];
    assert(typeof ref === "string" && ref.startsWith("link:"), "Runtime 未声明 " + id);
    await link(runtime, id, await restore(resolve(plugins, "runtime", ref.slice(5)), id));
  }
  await link(file("app"), "@just-run/runtime", runtime);
  await run("runtime", `
    import { connectService, ServiceError } from "@just-run/runtime/remote";
    import { connectService as combined } from "@just-run/runtime/service";
    const connect = process.argv[2];
    await assert.rejects(connectService({ instance: "desk" }), /connect/);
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
    } finally {
      await Promise.all([client.close(), other.close()]);
    }
  `, address);
  const job = { run: { $count: "hello" } };
  assert.deepEqual(requests, [["ok", job], ["changed", job], ["lost", job], slots]);
});
