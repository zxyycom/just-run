import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, cp, mkdir, readFile, realpath, symlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { json } from "node:stream/consumers";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { object } from "@just-run/contracts/values";
import { projectWorkspace } from "../support/workspace.ts";
import { clientEndpoint } from "./fixtures/client-endpoint.ts";

const plugins = join(import.meta.dirname, "../../plugins");

async function dependencies(source: string, name: string) {
  const file = join(source, "package.json");
  const pkg: unknown = JSON.parse(await readFile(file, "utf8"));
  assert(object(pkg), file);
  assert.equal(pkg.name, name, file);
  const { dependencies = {}, optionalDependencies = {}, peerDependencies = {}, peerDependenciesMeta = {} } = pkg;
  assert(object(dependencies) && object(optionalDependencies) && object(peerDependencies) && object(peerDependenciesMeta), file);
  for (const id of Object.keys(peerDependencies)) {
    const meta = peerDependenciesMeta[id];
    assert(object(meta) && meta.optional === true, name + " 要求安装 " + id);
  }
  return { ...dependencies, ...optionalDependencies };
}

async function consumer(t: TestContext, allowed: string[]) {
  const { path, home, file, put, cleanup } = await projectWorkspace(t);
  await put("app/package.json", { private: true, type: "module" });
  async function link(dir: string, id: string, source: string) {
    const dest = join(dir, "node_modules", id);
    await mkdir(dirname(dest), { recursive: true });
    await symlink(source, dest, "junction");
  }
  // 按生产声明恢复副本，不从父包或开发树补齐 JR 依赖。Runtime 只装配地址入口。
  const copies = new Map<string, string>();
  async function restore(source: string, name: string, selected?: string[]): Promise<string> {
    const target = file("packages/" + basename(name));
    const prior = copies.get(name);
    if (prior) {
      assert.equal(source, prior, name + " 的链接目标不一致");
      return target;
    }
    const declared = await dependencies(source, name);
    copies.set(name, source);
    await cp(source, target, {
      recursive: true, filter: item => !["node_modules", "benchmarks", "consumer", "examples"].includes(basename(item)),
    });
    for (const id of selected ?? Object.keys(declared)) {
      assert(selected || allowed.includes(id), name + " 多出生产依赖 " + id);
      const ref = declared[id];
      assert(typeof ref === "string", name + " 未声明 " + id);
      if (id.startsWith("@just-run/")) assert(ref.startsWith("link:"), name + " 未链接 " + id);
      const dependency = ref.startsWith("link:") ? await restore(resolve(source, ref.slice(5)), id)
        : await realpath(join(source, "node_modules", id));
      await link(target, id, dependency);
    }
    return target;
  }

  async function install(directory: string, name: string, selected?: string[]) {
    await link(file("app"), name, await restore(join(plugins, directory), name, selected));
  }
  async function run(script: string, ...args: string[]) {
    const source = file("app/" + script);
    await copyFile(join(import.meta.dirname, "fixtures", script), source);
    await promisify(execFile)(process.execPath, ["--no-global-search-paths", source, ...args], {
      cwd: path, env: { HOME: home, USERPROFILE: home, JR_HOME: file("jr"), SystemRoot: process.env.SystemRoot,
        TMPDIR: path, TMP: path, TEMP: path },
      windowsHide: true, timeout: 15_000,
    });
  }
  return { install, run, put, cleanup };
}

test("独立 Inputs 读请求不加载摘要和暂存，交接文件和 stdin 不需要网络客户端或执行器", async t => {
  const { install, run, put } = await consumer(t,
    ["@just-run/contracts", "@just-run/dsl", "@just-run/paths", "yaml"]);
  await install("inputs", "@just-run/inputs");
  await put("jobs/request.json", { run: { $show: { src: { $file: "a" }, stream: { $file: "-" } } } });
  await put("jobs/a", "abc");
  await run("inputs.mjs");
});

test("只按 Remote 生产依赖提交和查单；Runtime 按地址调用也不需要 Service", async t => {
  const { install, run, cleanup } = await consumer(t,
    ["@just-run/contracts", "@just-run/schema", "@just-run/dsl", "ajv", "yaml"]);
  await install("service/remote", "@just-run/remote");

  const requests: unknown[] = [];
  const address = await clientEndpoint(cleanup, async (req, res) => {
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
    const id = req.url?.split("/")[2];
    const put = req.method === "PUT";
    if (put) {
      requests.push([req.method, req.url, await json(req)]);
      if (id === "lost") return res.destroy();
    } else {
      requests.push([req.method, req.url]);
    }
    const executionId = id === "changed" && !put ? "other" : "original";
    const status = put ? "queued" : "done";
    const result = !put && id !== "missing" ? 5 : undefined;
    res.end(JSON.stringify({
      id, submissionId: "accepted-" + id, status,
      items: [{ id: "default", action: "count", taskId: "task", executionId, status, result }],
    }));
  });
  await run("remote.mjs", address);
  const slots = ["GET", "/slots", "opaque"];
  assert.deepEqual(requests.splice(0), [
    slots, ["PUT", "/jobs/data", {
      defs: { label: { $file: "data" } },
      run: { $count: { literal: { $ref: "#/defs/label" } } }, schedule: { limits: { cpu: 1 } },
    }],
    ["GET", "/jobs/data"], ["GET", "/jobs/missing"],
    slots, ["PUT", "/jobs/ref", {
      run: { $show: { label: { $file: "data" }, src: { $ref: "#/schedule/limits/cpu" } } },
      schedule: { limits: { cpu: 1 } },
    }],
    slots, // 引用把本地输入带入槽内，不得发单。
    slots, slots, // eagle、library 分别查槽，不能补件或发单。
  ]);

  await install("runtime", "@just-run/runtime", ["@just-run/contracts", "@just-run/remote"]);
  await run("runtime-remote.mjs", address);
  const job = { run: { $count: "hello" } };
  assert.deepEqual(requests, [
    ["PUT", "/jobs/ok", job], ["GET", "/jobs/ok"],
    ["PUT", "/jobs/changed", job], ["GET", "/jobs/changed"],
    ["PUT", "/jobs/lost", job], ["GET", "/jobs/lost"], slots,
  ]);
});
