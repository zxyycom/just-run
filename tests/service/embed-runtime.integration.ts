// node tests/service/embed-runtime.integration.ts [--cost]：全新消费目录，离线装包，只有测试服务持有业务动作。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import manifest from "../../plugins/runtime/package.json" with { type: "json" };
import { libraryOptions, packLibrary } from "../../scripts/pack-library.ts";
import { buildLibrary } from "../../plugins/build/library.ts";
import { configureInstance, connectInstance } from "../../plugins/service/instances.ts";
import { object } from "../../plugins/contracts/model.ts";
import { withPnpm } from "../../plugins/pnpm/pnpm.ts";
import { installHost } from "../support/idle-fixture.ts";
import { checkedOutput } from "./child-output.ts";
import { listen, loopback } from "../support/loopback.ts";

// Windows 上服务端口关闭后，子进程可能还在退出，其 cwd 的释放晚于 shutdown 回执。
const root = await mkdtemp(join(tmpdir(), "jr consumer-"));
await using cleanup = {
  [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
};
const at = (file: string) => join(root, file);
const token = randomUUID();
process.env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: at("home"), HOME: root, USERPROFILE: root,
  TMPDIR: root, TEMP: root, TMP: root, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"), JR_TEST_TOKEN: token,
};
const runtimeProject = join(import.meta.dirname, "../../plugins/runtime");
// 纯运行时入口不应因打包而引入 CLI、终端或 YAML 实现。
const runtime = await buildLibrary({
  ...await libraryOptions(runtimeProject), out: at("runtime-check"), entries: ["./runtime"],
});
assert(!Object.hasOwn(JSON.parse(await readFile(at("runtime-check/package.json"), "utf8")), "devDependencies"));
assert(!runtime.inputs["./runtime"].some(file => /(^|[\\/])(yaml|terminal|cli)([\\/]|\.ts$)/.test(file)));
const tarball = await packLibrary(runtimeProject, root);
const app = at("app");
await cp(join(import.meta.dirname, "../../plugins/runtime/consumer"), app, { recursive: true });
const put = (name: string, value: unknown) => writeFile(join(app, name), typeof value === "string" ? value : JSON.stringify(value));
await put("package.json", {
  name: "consumer", private: true, type: "module", dependencies: { [manifest.name]: "file:../" + basename(tarball) },
});
await withPnpm({ operation: "install", directory: app }, async () => {});
const installed = join(app, "node_modules", manifest.name);
const delivered = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
assert(!Object.hasOwn(delivered, "devDependencies"));
assert.deepEqual(delivered.dependencies ?? {}, {});
for (const file of manifest.files.filter(file => file.endsWith(".md"))) {
  assert.ok((await readFile(join(installed, file), "utf8")).trim(), `随包说明为空：${file}`);
}
await cp(join(installed, "examples"), app, { recursive: true });
const node = async (...args: string[]) => {
  const { stdout, stderr } = await checkedOutput(promisify(execFile)(process.execPath, args, {
    cwd: app, windowsHide: true, timeout: 30_000, env: { ...process.env, PATH: dirname(process.execPath) },
  }), token);
  assert.equal(stderr, "");
  return stdout.trim();
};
for (const file of ["count.mjs", "count.ts", "lifecycle.mjs"]) assert.equal(await node(file), "5");
assert.equal(await node("table.ts"), "8");
assert.equal(await node("dashboard.mjs"), "ok");

const connect = await loopback();
await put("address.json", { connect });
const compiler = join(dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc");
await node(compiler, "--noEmit", "--strict", "--module", "NodeNext", "--target", "ES2024",
  "--resolveJsonModule", "--noUncheckedSideEffectImports", "count.ts", "table.ts", "check.ts");
console.log("纯代码 JS/TS、事件与计时公开声明、严格类型检查通过");

await put("jr.yaml", {
  version: "1.0.0", plugins: { lib: "./lib.yaml", keys: "./keys.yaml" },
  exports: { actions: {
    "keys.hidden": "./outer.mjs",
    count: { module: "./actions.mjs#count", schema: { type: "string" }, readOnly: true },
    route: { module: "./actions.mjs#route", callbacks: { "/via": {} } },
    read: { module: "./actions.mjs#read", slots: ["/from"] },
    unrelated: "./missing.mjs",
  } },
});
await put("actions.mjs", [
  "export const count = text => text.length;",
  "export const route = ({via}, ctx) => ctx.call(via, {from: {$count: 'hello'}});",
  "export const read = ({from}, ctx) => ctx.get(from);",
].join("\n"));
await put("next.mjs", "export default text => text.length + 1;");
await put("lib.yaml", {
  defaultAction: "size",
  plugins: {
    count: { module: "./next.mjs", readOnly: true },
    route: { module: "./actions.mjs#route", callbacks: { "/via": {} } },
    read: { module: "./actions.mjs#read", slots: ["/from"] },
  },
  exports: { actions: { size: "./actions.mjs#count", combo: "./combo.yaml" } },
});
await put("combo.yaml", { run: { $route: { via: { $read: {} } } } });
await put("keys.yaml", {
  version: "1.0.0", defaultAction: "route", plugins: { hidden: "./inner.mjs" },
  exports: { actions: { route: "./route.yaml" } },
});
await put("route.yaml", { run: { $hidden: null } });
await put("inner.mjs", "let n = 0; export const key = () => 1; export default () => 'inner-' + ++n;");
await put("outer.mjs", "export const key = () => 1; export default () => 'outer';");
if (process.argv.includes("--cost")) console.log(await node("--expose-gc", "cost.mjs"));

// 由实例配置先以 0700 创建 JR_HOME，避免安装时按宽松的 umask 创建组可写目录。
const { config } = await configureInstance("desk", connect, true);
await installHost(root);
const file = (name: string) => join(dirname(config), name);
await writeFile(config, JSON.stringify({
  listen: connect, state: "jobs.json", auth: { local: true, tokenEnv: "JR_TEST_TOKEN" }, autoStart: true,
  init: { limits: { cpu: 1 }, plugins: {
    count: { module: "./service.mjs#count", schema: { type: "string" }, resultSchema: { type: "integer" } },
    held: { module: "./service.mjs#count", uses: { cpu: 1 } },
    fail: "./service.mjs#fail", unsure: "./service.mjs#unsure",
  } },
}));
await writeFile(file("service.mjs"), [
  'import { appendFileSync } from "node:fs";',
  'export const count = text => { appendFileSync(new URL("calls", import.meta.url), text + ";"); return text.length; };',
  'export const fail = (_, ctx) => ctx.fail("failed");',
  'export const unsure = async (_, ctx) => { await ctx.save("ticket"); throw new Error("unknown"); };',
].join("\n"));
// 由已安装的库按授权拉起空闲端口上的本次实例。清理只连接原实例，不能触发再次启动。
const existing = () => connectInstance("desk", { connectOnly: true });
await assert.rejects(existing(), { refused: true });
try {
  assert.equal(await node("check.ts"), "");
  assert.equal(await node("local.mjs"), "");
  console.log("同一函数切换环境、按需绑定、校验、嵌套、额度、取消、切版与关闭通过");

  // 吞掉已受理的第一份回执；续查必须到原服务，不能新建提交或改成本地执行。
  const submissions: string[] = [];
  const queries: string[] = [];
  const owner = await existing();
  await owner.manage("pause-limit", { name: "cpu" });
  const original = owner.health.instance;
  assert(typeof original === "string");
  const replacement = randomUUID();
  let switched = false;
  let leaked = false;
  let droppedStatus: number | undefined;
  function receipt(id: string, item: { action: string } & (
    | { status: "failed"; error: string | undefined }
    | { status: "queued" | "running" }
    | { status: "done"; result: number; executionId?: string }
  )) {
    return JSON.stringify({
      id, submissionId: "submission-" + id, status: item.status,
      items: [{ id: "default", taskId: "task-" + id, executionId: "execution-" + id, ...item }],
    });
  }
  await using relay = createServer((req, res) => {
    if (switched) {
      leaked ||= !!req.headers.authorization || req.url !== "/health";
      res.writeHead(401, { "X-Just-Run": "1", "X-Just-Run-Instance": replacement });
      return res.end(JSON.stringify({ error: "需要授权" }));
    }
    if (req.url?.startsWith("/jobs/") && req.method === "PUT") {
      submissions.push(req.url);
      if (req.url === "/jobs/echo-auth" || req.url === "/jobs/wrong-poll" || req.url === "/jobs/changed-execution") {
        req.resume();
        res.writeHead(200, { "X-Just-Run": "1", "X-Just-Run-Instance": original });
        if (req.url === "/jobs/echo-auth") {
          return res.end(receipt("echo-auth", { action: "count", status: "failed", error: req.headers.authorization }));
        }
        return res.end(receipt(req.url.slice("/jobs/".length), { action: "count", status: "queued" }));
      }
      if (req.url === "/jobs/wrong-action") {
        req.resume();
        res.writeHead(200, { "X-Just-Run": "1", "X-Just-Run-Instance": original, "Content-Type": "application/json" });
        return res.end(receipt("wrong-action", { action: "other", status: "done", result: 5 }));
      }
    }
    if (req.url?.startsWith("/jobs/") && req.method === "GET") {
      queries.push(req.url);
      if (req.url === "/jobs/wrong-poll") {
        res.writeHead(200, { "X-Just-Run": "1", "X-Just-Run-Instance": original });
        return res.end(receipt("wrong-poll", { action: "other", status: "running" }));
      }
      if (req.url === "/jobs/changed-execution") {
        res.writeHead(200, { "X-Just-Run": "1", "X-Just-Run-Instance": original });
        return res.end(receipt("changed-execution", { action: "count", status: "done", executionId: "replacement", result: 5 }));
      }
      switched = true;
      res.writeHead(403, { "X-Just-Run": "1", "X-Just-Run-Instance": original });
      return res.end(JSON.stringify({ error: "查询授权失效" }));
    }
    const drop = req.method === "PUT" && submissions.length === 1;
    const upstream = request("http://" + connect + req.url, {
      method: req.method, headers: req.headers, signal: AbortSignal.timeout(6000),
    }, reply => {
      if (drop) {
        droppedStatus = reply.statusCode;
        reply.resume();
        return res.destroy();
      }
      res.writeHead(reply.statusCode!, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  assert.equal(await node("service.mjs", connect, await listen(relay), await loopback()), "");
  assert.equal(droppedStatus, 200, "必须先受理再丢回执");
  assert.deepEqual(submissions.slice(1), [
    "/jobs/wrong-action", "/jobs/echo-auth", "/jobs/wrong-poll", "/jobs/changed-execution", "/jobs/unused", "/jobs/revoked",
  ]);
  await assert.rejects(owner.query("unused"), { statusCode: 404 }, "服务拒绝未知动作后不能留下已受理批次");
  assert.deepEqual(queries, ["/jobs/wrong-poll", "/jobs/changed-execution", "/jobs/revoked"]);
  assert(!leaked, "换实例后不能向新监听者发送原授权或业务请求");
  assert.equal(await readFile(file("calls"), "utf8"), "hello;".repeat(4));
  // 同端口的新监听者即使知道旧实例号，也不能仅凭回显实例号取得本机凭据。
  await owner.shutdown();
  await assert.rejects(existing(), { refused: true });
  await using impostor = createServer((req, res) => {
    leaked ||= !!req.headers.authorization || req.url !== "/health";
    res.writeHead(401, { "X-Just-Run": "1", "X-Just-Run-Instance": original });
    res.end(JSON.stringify({ error: "需要授权" }));
  });
  impostor.listen(Number(connect.split(":")[1]), "127.0.0.1");
  await once(impostor, "listening");
  await assert.rejects(owner.list(), /本机实例身份/);
  assert(!leaked, "每次发送本机授权前都必须取得新证明");
  console.log("显式与受信连接、换实例拒发、提交及等待阶段、待核对/暂停、停止等待和按原单续查通过");
} finally {
  const live = await existing().catch((error: unknown) => {
    if (!object(error) || error.refused !== true) throw error;
  });
  if (live) {
    await live.shutdown();
    await assert.rejects(existing(), { refused: true });
  }
}
