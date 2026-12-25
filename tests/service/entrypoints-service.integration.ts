// node tests/service/entrypoints-service.integration.ts [just-run.min.mjs]。仅使用临时 JR_HOME、前台回环实例。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { openProject } from "../../packages/runtime/project.ts";
import { connectService } from "../../packages/runtime/service.ts";
import { configureInstance } from "../../plugins/just-run/service/instances.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { serve } from "../../plugins/just-run/service/server.ts";
import { loopback } from "../support/loopback.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-entry-service-"));
const home = process.env.JR_HOME = join(lab.path, "home");
const cli = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, "../../plugins/just-run/cli.ts");
const dirs = [join(lab.path, "one"), join(lab.path, "two")];
for (const dir of dirs) {
  await mkdir(dir);
  await writeFile(join(dir, "jr.yaml"), JSON.stringify({
    limits: { cpu: 1 },
    deployment: {
      copy: { action: "stamp" }, named: { action: "stamp", instance: "studio" },
      denied: { action: "closed" }, wrong: { action: "stamp", version: "2" },
    },
    exports: {
      actions: {
        copy: { module: "./never.mjs", uses: { cpu: 2 } }, named: "./never.mjs",
        missing: { module: "./never.mjs", hosted: true }, denied: "./never.mjs", wrong: "./never.mjs",
        local: { module: "./local.mjs", uses: { cpu: 1 } }, via: "./via.yaml", unhosted: "./never.mjs",
      },
      cli: { sample: { commands: { "echo <text>": { call: "$copy" }, fixed: { call: "./via.yaml" } } } },
    },
  }));
  await writeFile(join(dir, "never.mjs"), 'throw new Error("不得加载本地实现");');
  await writeFile(join(dir, "local.mjs"), 'export default () => "local";');
  await writeFile(join(dir, "via.yaml"), "run: {$copy: {text: yaml}}");
}

async function invoke(cwd: string, ...args: string[]) {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [cli, ...args], {
    cwd, timeout: 15000, windowsHide: true,
    env: { JR_HOME: home, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: args[0] === "sample" ? "jr" : "global-jr" },
  });
  assert.equal(stderr, "");
  return stdout.trim();
}

async function start(name: string) {
  const listen = await loopback();
  const { config } = await configureInstance(name, listen, false);
  await writeFile(config, JSON.stringify({
    listen, state: "jobs.json", log: "service.log", auth: { local: true }, autoStart: false,
    init: { plugins: { stamp: "./stamp.mjs" } },
  }));
  await writeFile(join(dirname(config), "stamp.mjs"), `
    let count = 0;
    export default input => [${JSON.stringify(name)}, ++count, input.text ?? input].join(":");`);
  const host = await serve(config);
  return { async [Symbol.asyncDispose]() { await host.close(); await host.closed; } };
}

const [one, two] = dirs;
const project = await openProject({ project: one });
try {
  assert.equal(await project.call("local", null), "local");
  await assert.rejects(project.call("copy", null), /default.*未授权实例/);
  await assert.rejects(project.call("missing", null), /缺少 deployment/);
  await assert.rejects(project.call("wrong", null), /部署版本/);
  await assert.rejects(project.submit("local", null), /显式托管/);
  // 入口应在导入有副作用的本地实现前拒绝提交。
  await assert.rejects(invoke(one, "run", "--submit", "unhosted", "x"),
    { code: 1, stdout: "", stderr: /显式托管/ });
  const preview: unknown = JSON.parse(await invoke(one, "preview", "copy", "ok"));
  assert(Array.isArray(preview) && preview.length === 1);
  assert.partialDeepStrictEqual(preview[0], { action: "copy", input: "ok" });
  await using first = await start("default");
  await using named = await start("studio");
  assert.equal(await invoke(one, "sample", "echo", "A"), "default:1:A");
  assert.equal(await invoke(two, "sample", "echo", "B"), "default:2:B");
  assert.equal(await invoke(two, "sample", "fixed"), "default:3:yaml");
  assert.equal(await project.call("via", null), "default:4:yaml");
  assert.equal(await project.call("named", { text: "C" }), "studio:1:C");
  await assert.rejects(project.call("denied", null), { target: "default", action: "closed", status: "rejected" });
  const receipt: unknown = JSON.parse(await invoke(two, "run", "--submit", "--id", "early", "copy", "D"));
  assert.partialDeepStrictEqual(receipt, { id: "early" });
  const client = await connectService({ instance: "default" });
  async function result(id: string) {
    const signal = AbortSignal.timeout(5000);
    for (;;) {
      const receipt = await client.query(id, { signal });
      if (receipt.status === "done") return receipt.items[0].result;
      assert(["queued", "running"].includes(receipt.status));
      await delay(10, undefined, { signal });
    }
  }
  try {
    assert.equal(await result("early"), "default:5:D");
    // 请求体收完后断开；是否真正受理由下面的原号查询证明。
    const events = channel("http.server.request.start");
    let dropped = 0;
    function lose(message: unknown) {
      if (!object(message)) return;
      const req = message.request;
      if (req instanceof IncomingMessage && req.method === "PUT" && req.url === "/jobs/lost") {
        req.once("end", () => {
          dropped++;
          req.socket.destroy();
        });
      }
    }
    events.subscribe(lose);
    try {
      await assert.rejects(project.call("copy", "E", { id: "lost" }),
        { target: "default", id: "lost", stage: "submit", status: "unknown" });
    } finally {
      events.unsubscribe(lose);
    }
    assert.equal(dropped, 1, "应命中断线且不能自动重投原单");
    assert.equal(await result("lost"), "default:6:E");
    const next = await project.submit("copy", "F", { id: "after" });
    assert.equal(next.id, "after");
    assert.equal(await result("after"), "default:7:F");
  } finally {
    await client.close();
  }
  await project.close();
  assert.equal(await invoke(one, "sample", "echo", "G"), "default:8:G");
  console.log("独立 CLI、默认/具名实例、预览、拒绝、断线按原号查询、关闭后复用通过");
} finally {
  await project.close();
}
