// node workflows/service-delivery.ts <第二轮构建目录>
import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { copyFile, cp, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { object } from "../src/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr service delivery-"));
const root = lab.path;
const entry = join(root, "jr.mjs");
const app = join(root, "examples/service");
const reader = join(app, "reader");
const env = {
  SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root,
  JR_HOME: join(root, "home"), JR_INVOKED_AS: "global-jr",
};
const flags = ["--no-global-search-paths"];
const run = promisify(execFile);
async function invoke(file: string, cwd: string, ...args: string[]): Promise<unknown> {
  const { stdout } = await run(process.execPath, [...flags, file, ...args], {
    cwd, env, windowsHide: true, timeout: 20_000, killSignal: "SIGKILL",
  });
  return JSON.parse(stdout);
}

// 发布之后不再从作者目录取任何示例或业务模块。安装和试用都不接触用户的 JR_HOME。
const dist = resolve(process.argv[2] ?? "dist");
const builder = join(dist, "just-run.min.mjs");
const feed = join(root, "feed");
await invoke(builder, resolve(import.meta.dirname, ".."), "publish", dist, feed);
const install = await invoke(builder, root, "install", join(feed, "jr.yaml"));
assert(install && typeof install === "object" && "projects" in install && Array.isArray(install.projects));
const [manifest] = install.projects;
assert(typeof manifest === "string");
await rename(feed, join(root, "offline"));
const release = dirname(manifest);
const installed = join(release, "just-run.min.mjs");
assert.partialDeepStrictEqual(await invoke(installed, root, "check"), { readme: join(release, "README.md") });
await copyFile(installed, entry);
for (const dir of ["plugins/just-run/service", "examples/service"]) {
  await cp(join(release, dir), join(root, dir), { recursive: true });
}
await rename(env.JR_HOME, join(root, "retired"));

for (const name of ["svc.request", "svc.query"]) {
  const info = await invoke(entry, reader, "plugin", "info", name, "--project", ".");
  assert.partialDeepStrictEqual(info, {
    name,
    schema: { type: "object", required: name === "svc.request" ? ["id", "request"] : ["id"] },
    resultSchema: { type: "object", required: ["id", "status", "items"] },
    ...(name === "svc.request" ? { opaque: ["/request"] } : { readOnly: true }),
  });
}
const tasks = await invoke(entry, app, "preview", "request.yaml");
assert(Array.isArray(tasks) && tasks.length === 1 && tasks[0].action === "svc.request");
assert.partialDeepStrictEqual(tasks[0].input, {
  config: "./service.yaml", id: "sample-1", wait: true,
  request: { run: { $choose: { from: { $candidates: { round: 1 } }, by: { $stable: {} } } } },
});
console.log("离线首装：仅凭安装副本加载服务客户端、查询契约并预览请求");

const config = join(app, "service.yaml");
{
  await using probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert(address && typeof address === "object");
  const source = await readFile(config, "utf8");
  assert.match(source, /^listen: /m);
  // 安装副本可能保留只读属性，另存测试端口，不修改原件权限。
  await rename(config, join(app, "service.example.yaml"));
  await writeFile(config, source.replace(/^listen: .+$/m, "listen: 127.0.0.1:" + address.port), { flag: "wx" });
}

async function check(cwd: string, file: string, id: string, result: string) {
  const rows = await invoke(entry, cwd, "run", file);
  assert(Array.isArray(rows) && rows.length === 1 && object(rows[0]));
  const receipt = rows[0].result;
  assert(object(receipt) && Array.isArray(receipt.items) && receipt.items.length === 1 && object(receipt.items[0]));
  assert.partialDeepStrictEqual(receipt, { id, status: "done", items: [{ status: "done", result }] });
  return receipt.items[0];
}

const child = fork(entry, ["serve", config], {
  cwd: app, env, execArgv: flags, timeout: 60_000, killSignal: "SIGKILL",
});
const exit = once(child, "exit");
try {
  // 端口被抢占时，不向其他服务提交请求或发送关闭命令。
  const [ready] = await Promise.race([once(child, "message"), exit]);
  assert.equal(ready, "ready");
  await check(app, "request.yaml", "sample-1", "A");

  // 由使用方替换回调；提交号每次更新，采集键只在新一轮变化。
  const input = tasks[0].input;
  const choice = input.request.run.$choose;
  choice.by = { $fast: {} };
  for (const [id, round] of [["sample-2", 1], ["sample-3", 2]] as const) {
    choice.from.$candidates.round = round;
    await writeFile(join(app, "next.json"), JSON.stringify({ run: { "$svc.request": { ...input, id } } }));
    await check(app, "next.json", id, "B");
  }
  const { taskId, executionId } = await check(reader, "query.yaml", "sample-1", "A");
  assert(typeof taskId === "string" && typeof executionId === "string");
  await writeFile(join(app, "find.json"), JSON.stringify({ run: { "$svc.queryExecutions": {
    config: "./service.yaml", executionIds: [executionId],
  } } }));
  assert.partialDeepStrictEqual(await invoke(entry, app, "run", "find.json"), [
    { result: { items: [{ batchId: "sample-1", taskId, executionId, result: "A" }] } },
  ]);
  const batches = await invoke(entry, app, "batch", "list", "--config", config);
  assert.partialDeepStrictEqual(batches, { total: 3, items: [
    { id: "sample-1", status: "done" }, { id: "sample-2", status: "done" }, { id: "sample-3", status: "done" },
  ] });
  assert.equal(await readFile(join(app, "samples.log"), "utf8"), "1\n2\n");
  assert.partialDeepStrictEqual(await invoke(entry, app, "service", "shutdown", "--config", config), { closed: true });
  assert.equal((await exit)[0], 0);
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exit;
  }
}
console.log("安装版回环：切换回调 A → B，跨项目续查 A；三次提交，两轮各采集一次");
