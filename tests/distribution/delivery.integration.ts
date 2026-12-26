// bun run build && node tests/distribution/delivery.integration.ts [构建目录]
import assert from "node:assert/strict";
import { execFile, fork, type ChildProcess } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { object } from "../../plugins/contracts/model.ts";
import { loopback } from "../support/loopback.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-delivery-"));
const cwd = dir.path;
const dist = process.argv[2] ?? resolve(import.meta.dirname, "../../dist");
const hosted = join(cwd, "hosted");
const entry = join(cwd, "dist/just-run.min.mjs");
const env = {
  SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd, TEMP: cwd, TMP: cwd, TMPDIR: cwd,
  JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "global-jr", JR_DELIVERY_ADMIN: randomUUID(),
};
const run = promisify(execFile);
const flags = ["--no-global-search-paths"];
await mkdir(join(cwd, "dist"));
await copyFile(join(dist, "just-run.min.mjs"), entry);
await mkdir(hosted);
await copyFile(new URL("../support/host-job.mjs", import.meta.url), join(hosted, "job.mjs"));
await writeFile(join(hosted, "next.mjs"), 'export default value => "v2:" + value;');
await writeFile(join(hosted, "request.yaml"), "run: {$job: {src: {$file: ./input.txt}}}");
const input = Buffer.from("synthetic delivery input");
const src = { sha256: hash("sha256", input), size: input.length };
await writeFile(join(hosted, "input.txt"), input);

const listen = await loopback();
const config = join(hosted, "service.json");
await writeFile(config, JSON.stringify({
  listen, state: "state.json", log: "service.log", auth: { adminTokenEnv: "JR_DELIVERY_ADMIN" },
  init: { plugins: { job: {
    module: "./job.mjs", version: "1.0.0", slots: ["/src"],
    schema: { type: "object", required: ["src"], properties: { src: { type: "object" } } },
  } } },
  catalog: { next: { module: "./next.mjs", version: "2.0.0" } },
}));

async function cli(group: "service" | "batch", command: string, ...args: string[]) {
  const { stdout } = await run(process.execPath, [
    ...flags, entry, group, command, "--connect", listen, "--token-env", "JR_DELIVERY_ADMIN", ...args,
  ], { cwd, env, windowsHide: true, timeout: 15_000 });
  const reply: unknown = JSON.parse(stdout);
  assert(object(reply), group + " " + command + " 应返回对象");
  return reply;
}

async function serve(work: (child: ChildProcess) => Promise<void>) {
  const child = fork(entry, ["serve", config], {
    cwd, env, execArgv: flags, timeout: 30_000, killSignal: "SIGKILL",
  });
  const exit = once(child, "exit");
  try {
    // 端口被抢占时不连接、更不关闭其他服务。
    const [ready] = await Promise.race([once(child, "message"), exit]);
    assert.equal(ready, "ready");
    await work(child);
    assert.equal((await cli("service", "shutdown")).closed, true);
    assert.equal((await exit)[0], 0);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exit;
    }
  }
}

const submit = ["--id", "trial", "hosted/request.yaml"];
const calls = () => readFile(join(hosted, "calls"), "utf8");
let submissionId: string;
await serve(async child => {
  await assert.rejects(cli("batch", "submit", ...submit), { code: 1, stdout: "", stderr: /--inputs.*授权/ });
  await assert.rejects(readFile(join(hosted, "blobs", src.sha256)), { code: "ENOENT" });
  await assert.rejects(cli("batch", "submit", "--id", "bad", "job", "invalid"),
    { code: 1, stdout: "", stderr: /job.*schema/ });
  await assert.rejects(calls(), { code: "ENOENT" });
  const [[saved], receipt] = await Promise.all([
    once(child, "message", { signal: AbortSignal.timeout(20_000) }),
    cli("batch", "submit", ...submit, "--inputs"),
  ]);
  assert.equal(saved, "saved");
  assert.equal(receipt.id, "trial");
  assert(typeof receipt.submissionId === "string" && receipt.submissionId.length > 0);
  submissionId = receipt.submissionId;
  assert.equal((await cli("batch", "status", "trial")).status, "running");
  // 旧单已外发。重启时当前绑定没有 resume，只有冻结的第一版能续查原单。
  await cli("service", "manage", "register", JSON.stringify({ name: "job", alias: "next" }));
});
assert.equal(await calls(), "start;");
console.log("独立 CLI、外置 JS、输入授权和 Schema 通过；保存原单、切版后关闭。");

await serve(async () => {
  const receipt = await cli("batch", "wait", "trial");
  assert.partialDeepStrictEqual(receipt, { id: "trial", submissionId, status: "done" });
  assert(Array.isArray(receipt.items) && receipt.items.length === 1 && object(receipt.items[0]));
  assert.equal(receipt.items[0].status, "done");
  assert.equal(receipt.items[0].version, "1.0.0");
  assert.deepEqual(receipt.items[0].result, { id: "job-1", input: { src } });
  await cli("batch", "submit", "--id", "fresh", "job", "hello");
  assert.partialDeepStrictEqual(await cli("batch", "wait", "fresh"), {
    id: "fresh", status: "done", items: [{ version: "2.0.0", result: "v2:hello" }],
  });
  assert.partialDeepStrictEqual(await cli("service", "fetch", src.sha256, "output.txt"), src);
  assert.deepEqual(await readFile(join(cwd, "output.txt")), input);
});
assert.equal(await calls(), "start;resume:job-1;");
console.log("重启后第一版只接续 job-1，新单使用第二版；CLI fetch 取回原附件，摘要、大小和内容一致。");
