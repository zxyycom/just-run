// bun run build && node workflows/delivery.ts [构建目录]
import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { upstream } from "../examples/generate/upstream.ts";
import { object } from "../src/model.ts";

async function loopback() {
  await using probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert(address && typeof address === "object");
  return "127.0.0.1:" + address.port;
}

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-delivery-"));
await using site = await upstream();
const cwd = dir.path;
const dist = process.argv[2] ?? resolve(import.meta.dirname, "../dist");
const hosted = join(cwd, "examples/hosted");
const entry = join(cwd, "dist/just-run.min.mjs");
const env = {
  SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
  JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "global-jr", JR_DELIVERY_ADMIN: randomUUID(),
};
const run = promisify(execFile);
const flags = ["--no-global-search-paths"];
await mkdir(join(cwd, "dist"));
await copyFile(join(dist, "just-run.min.mjs"), entry);
await mkdir(hosted, { recursive: true });
// 托管示例需要 Generate 的绑定工厂，和独立安装的 generate 命令、动作是不同入口。
await run("bun", [
  "--no-env-file", "build", "index.ts", "--target=node", "--format=esm", "--minify",
  "--outfile=" + join(hosted, "factories.mjs"),
], { cwd: resolve(import.meta.dirname, "../plugins/generate"), windowsHide: true, timeout: 30_000 });
for (const name of ["site.mjs", "upload.mjs", "generate.mjs", "request.yaml"]) {
  await copyFile(resolve(import.meta.dirname, "../examples/hosted", name), join(hosted, name));
}
await writeFile(join(hosted, "port.json"), new URL(site.origin).port);
const input = "synthetic delivery input";
await writeFile(join(hosted, "input.txt"), input);

// 用同一工厂给宿主提供声明，不在配置里手抄槽位和 Schema。
const listen = await loopback();
const plugins: Record<string, unknown> = {};
for (const name of ["upload", "generate"]) {
  const { spec } = await import(pathToFileURL(join(hosted, name + ".mjs")).href);
  plugins[name] = { module: "./" + name + ".mjs", ...spec };
}
const config = join(hosted, "service.json");
await writeFile(config, JSON.stringify({
  listen, state: "state.json", log: "service.log", auth: { adminTokenEnv: "JR_DELIVERY_ADMIN" },
  init: { limits: { submit: 1, in_flight: 1 }, plugins },
}));

async function cli(group: "service" | "batch", command: string, ...args: string[]) {
  const { stdout } = await run(process.execPath, [
    ...flags, entry, group, command, "--connect", listen, "--token-env", "JR_DELIVERY_ADMIN", ...args,
  ], { cwd, env, windowsHide: true, timeout: 15_000 });
  return JSON.parse(stdout);
}

async function serve(work: () => Promise<void>) {
  const child = fork(entry, ["serve", config], {
    cwd, env, execArgv: flags, timeout: 30_000, killSignal: "SIGKILL",
  });
  const exit = once(child, "exit");
  try {
    // 端口被抢占时不连接、更不关闭其他服务。
    const [ready] = await Promise.race([once(child, "message"), exit]);
    assert.equal(ready, "ready");
    await work();
    assert.equal((await cli("service", "shutdown")).closed, true);
    assert.equal((await exit)[0], 0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exit;
    }
  }
}

// 首次查单时已保存上游身份，但还没有结果。把回包留到重启后。
const polling = Promise.withResolvers<string>();
site.hooks.gate = async (phase, response, path) => {
  if (phase !== "poll") return;
  polling.resolve(path);
  await once(response, "close");
};
const submit = ["--id", "shot", "examples/hosted/request.yaml"];
const { calls } = site;
await serve(async () => {
  await assert.rejects(cli("batch", "submit", ...submit), { code: 1, stdout: "", stderr: /--inputs.*授权/ });
  await assert.rejects(cli("batch", "submit", "--id", "bad", "generate", "invalid"),
    { code: 1, stdout: "", stderr: /generate.*schema/ });
  assert.partialDeepStrictEqual(calls, { heads: 0, puts: 0, submits: 0 });
  assert.equal((await cli("batch", "submit", ...submit, "--inputs")).id, "shot");
  const path = await Promise.race([polling.promise, delay(10_000, null, { ref: false })]);
  assert.equal(path, "/history/job-1");
  assert.equal((await cli("batch", "status", "shot")).status, "running");
  const [submission] = site.submissions;
  assert(object(submission) && object(submission.prompt) && object(submission.prompt["1"]));
  const { inputs } = submission.prompt["1"];
  assert(object(inputs));
  assert.equal(inputs.text, "fixture");
  assert.deepEqual(inputs.media, [
    { role: "reference_image", source: "url", url: site.origin + "/a/" + hash("sha256", input) },
  ]);
});
assert.deepEqual([calls.puts, calls.submits, calls.downloads], [1, 1, 0]);
console.log("独立 CLI、外置 JS、输入授权和 Schema 通过；上传 1、提交 1，首次查单中关闭。");

site.hooks.gate = undefined;
await serve(async () => {
  const receipt = await cli("batch", "wait", "shot");
  assert.equal(receipt.status, "done");
  const result = receipt.items[0].result;
  const bytes = Buffer.from("synthetic:job-1");
  assert.deepEqual(result, { id: "job-1", files: [{ sha256: hash("sha256", bytes), size: bytes.length }] });
  await cli("service", "fetch", result.files[0].sha256, "output.txt");
  assert.deepEqual(await readFile(join(cwd, "output.txt")), bytes);
});
assert.deepEqual([calls.puts, calls.submits, calls.polls, calls.downloads], [1, 1, 2, 1]);
console.log("重启后续查 job-1，无重复上传或提交；取件 1 次，CLI fetch 摘要、大小和内容一致。");
