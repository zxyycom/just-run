// node workflows/clients.ts [完整交付目录]；只用离线依赖和自建回环服务。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { appendFile, copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import schema from "../plugins/generate/input.schema.json" with { type: "json" };
import { validator } from "../plugins/schema/index.ts";
import { connect } from "../src/client.ts";
import { object, type Json } from "../src/model.ts";
import { serve } from "../src/server.ts";
import cases from "./clients/protocol.json" with { type: "json" };

const source = resolve(import.meta.dirname, "..");
const distribution = resolve(process.argv[2] ?? source);
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-clients-"));
const file = (name: string) => join(lab.path, name);
const windows = process.platform === "win32";
const python = windows ? "python" : "python3";
const venv = file(windows ? "py/env/Scripts/python.exe" : "py/env/bin/python");
const exe = (name: string) => file("target/debug/" + name + (windows ? ".exe" : ""));
const env = {
  ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PIP_NO_CACHE_DIR: "1", PIP_NO_INDEX: "1",
  CARGO_NET_OFFLINE: "true", CARGO_TARGET_DIR: file("target"), PYTHONDONTWRITEBYTECODE: "1", JR_MISSING_FOR_TEST: "",
};
const run = promisify(execFile);
async function build(cwd: string, cmd: string, ...args: string[]) {
  const result = await run(cmd, args, { cwd: file(cwd), env, windowsHide: true, timeout: 120_000 });
  return result.stdout;
}

const docs = (await readFile(join(distribution, "docs/service/clients.md"), "utf8")).replaceAll("\r\n", "\n");
function snippet(language: string) {
  const code = docs.split("```" + language + "\n")[1]?.split("\n```")[0];
  assert(code, "缺少 " + language + " 示例");
  return code + "\n";
}

await mkdir(file("rs/src/bin"), { recursive: true });
await mkdir(file("py/clients/python/jr_client"), { recursive: true });
await mkdir(file("rs/clients/rust/src"), { recursive: true });
for (const path of ["pyproject.toml", "jr_client/__init__.py", "jr_client/py.typed"]) {
  await copyFile(join(distribution, "clients/python", path), file("py/clients/python/" + path));
}
for (const path of ["Cargo.toml", "Cargo.lock", "src/lib.rs"]) {
  await copyFile(join(distribution, "clients/rust", path), file("rs/clients/rust/" + path));
}
await writeFile(file("py/demo.py"), snippet("python"));
await writeFile(file("rs/Cargo.toml"), snippet("toml"));
await writeFile(file("rs/src/main.rs"), snippet("rust"));
await copyFile(join(import.meta.dirname, "clients/consume.py"), file("py/consume.py"));
await copyFile(join(import.meta.dirname, "clients/consume.rs"), file("rs/src/bin/consume.rs"));
await mkdir(file("rs/clients/rust/tests"));
await copyFile(join(source, "clients/rust/tests/input.rs"), file("rs/clients/rust/tests/input.rs"));

await build("py", python, "-m", "pip", "wheel", "--no-build-isolation", "--no-deps", "-w", "wheels", "./clients/python");
await build("py", python, "-m", "venv", "--without-pip", "env");
await build("py", python, "-m", "pip", "--python", venv, "install", "--find-links", "wheels", "jr-client");
await build("py", venv, "-I", "-B", "-m", "unittest", "discover", "-s", join(source, "clients/python/tests"));
await build("rs/clients/rust", "cargo", "test", "--frozen");
// 两个示例各自维护锁文件；用库锁初始化，避免离线解析时重新选择已撤回的版本。
const libraryLock = file("rs/clients/rust/Cargo.lock");
await copyFile(libraryLock, file("rs/Cargo.lock"));
await build("rs", "cargo", "build", "--offline");
console.log("空目录安装 Python、路径导入 Rust、各自本地测试和文档示例编译通过");

// 只投影 Generate 的五个字段。选定子集之外的约束交原描述验证。
const py = ["from typing import TypedDict, NotRequired", "from jr_client import Json", "import json", "class Draft(TypedDict):"];
const rs = ["#[derive(serde::Serialize)]", "struct Draft {"];
for (const name of ["profile", "model", "prompt", "duration", "backend"] as const) {
  const property = schema.properties[name];
  const required = schema.required.includes(name);
  const [p, r] = !("type" in property) ? ["dict[str, Json]", "serde_json::Map<String, serde_json::Value>"]
    : property.type === "integer" ? ["int", "u64"] : ["str", "String"];
  py.push("    " + name + ": " + (required ? p : "NotRequired[" + p + "]"));
  if (!required) rs.push('    #[serde(skip_serializing_if = "Option::is_none")]');
  rs.push("    " + name + ": " + (required ? r : "Option<" + r + ">") + ",");
}
py.push('x: Draft = {"profile":"demo","model":"echo","prompt":"sample","backend":{"seed":None}}',
  'assert Draft.__required_keys__ == {"profile", "model", "prompt"}', "print(json.dumps(x))");
rs.push("}", "fn main() {", 'let x = Draft { profile:"demo".into(), model:"echo".into(), prompt:"sample".into(),',
  'duration:None, backend:Some([("seed".into(), serde_json::Value::Null)].into_iter().collect()) };',
  'println!("{}", serde_json::to_string(&x).unwrap());', "}");
await writeFile(file("py/hints.py"), py.join("\n"));
await mkdir(file("hints/src"), { recursive: true });
await copyFile(libraryLock, file("hints/Cargo.lock"));
await writeFile(file("hints/Cargo.toml"), `[package]
name = "hints"
version = "0.1.0"
edition = "2024"
[dependencies]
serde = { version = "=1.0.229", features = ["derive"] }
serde_json = "=1.0.154"
`);
await writeFile(file("hints/src/main.rs"), rs.join("\n"));
const valid = validator(schema, "generate");
assert(valid);
for (const output of [await build("py", venv, "-I", "-B", "hints.py"), await build("hints", "cargo", "run", "--offline")]) {
  const value: unknown = JSON.parse(output);
  assert(object(value));
  assert.deepEqual(value, { profile: "demo", model: "echo", prompt: "sample", backend: { seed: null } });
  assert(valid(value));
  assert(!valid({ ...value, duration: 0 }));
}
console.log("公开动作描述的必填、可省略、可空值及服务校验差异通过");

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const target = server.address();
  assert(target && typeof target === "object");
  return "127.0.0.1:" + target.port;
}

const user = randomUUID();
type Language = "py" | "rs";
type Target = { address: string; instance: string; token?: string; timeout?: number };
async function consume(lang: Language, target: Target, op: string, id = "test-1", action = "echo", input: Json = null) {
  const demo = op === "demo";
  const cmd = lang === "py" ? venv : exe(demo ? "consumer" : "consume");
  const args = lang === "py" ? ["-I", "-B", demo ? "demo.py" : "consume.py"] : [];
  if (!demo) args.push(op, id, action, JSON.stringify(input));
  const token = target.token ?? user;
  const { stdout, stderr } = await run(cmd, args, {
    cwd: file(lang), windowsHide: true, timeout: 12_000,
    env: { ...env, JR_ADDRESS: target.address, JR_INSTANCE: target.instance,
      JR_USER: token, JR_TIMEOUT: String(target.timeout ?? 5) },
  });
  assert(!stderr.includes(token) && !stderr.includes("sensitive-test-data"), "诊断泄漏令牌或原文");
  const response: unknown = demo ? { id: stdout.trim() } : JSON.parse(stdout);
  assert(object(response));
  return response;
}

// 在各语言包外用同一套可控服务器响应，观察实际发出的请求，错端口不送令牌。
const languages: Language[] = ["py", "rs"];
let fault: typeof cases.errors[number] | undefined;
let polling = false;
let steps: string[] = [];
let probeSocket: Socket;
const value = cases.request.run.$echo;
// 模拟回执刻意不同于请求，直接返回调用实参不能冒充解码或轮询成功。
const expected = cases.receipt.items[0].result;
assert.notDeepEqual(expected, value);
await using mock = createServer(async (req, res) => {
  const at = req.url === "/health" ? req.headers.authorization ? "health" : "probe" : "job";
  steps.push(at === "job" ? req.method! : at);
  if (at === "probe") probeSocket = req.socket;
  else {
    assert(req.socket === probeSocket, "授权必须沿用匿名探测的连接");
    assert(req.headers.authorization === "Bearer " + user);
  }
  if (at === "job") {
    assert.equal(req.headers["x-just-run-instance"], cases.health.instance);
    assert.equal(req.url, "/jobs/test-1");
    let text = "";
    for await (const part of req.setEncoding("utf8")) text += part;
    if (req.method === "PUT") {
      assert.match(req.headers["content-type"] ?? "", /^application\/json(?:;|$)/i);
      assert.deepEqual(JSON.parse(text), cases.request);
    } else assert.equal(text, "");
  } else {
    assert.equal(req.method, "GET");
  }
  const bad = fault?.at === at ? fault : undefined;
  if (bad?.statusLine || bad?.extraHeader) {
    // 直接发送不合法的首行或字段名，避免测试服务器替客户端纠正语法。
    const body = JSON.stringify({ error: "unauthorized" });
    const lines = [bad.statusLine ?? "HTTP/1.1 401 Unauthorized", "Content-Type: application/json",
      "X-Just-Run: 1", "X-Just-Run-Instance: " + cases.health.instance, "Content-Length: " + Buffer.byteLength(body)];
    if (bad.extraHeader) lines.push(bad.extraHeader);
    req.socket.write([...lines, "", body].join("\r\n"));
    return;
  }
  const status = bad?.status ?? (at === "probe" ? 401 : 200);
  if (bad?.marker !== "") res.setHeader("X-Just-Run", bad?.marker ?? "1");
  if (at === "probe" && bad?.instance !== "") res.setHeader("X-Just-Run-Instance", bad?.instance ?? cases.health.instance);
  if (bad?.close) res.setHeader("Connection", "close");
  if (status >= 300 && status < 400) res.setHeader("Location", "/unexpected");
  res.setHeader("Content-Type", "application/json");
  res.statusCode = status;
  if (polling && at === "job" && req.method === "PUT") {
    res.end(JSON.stringify({ id: "test-1", status: "queued", items: [{ id: "default", status: "queued" }] }));
    return;
  }
  if (at === "job" && (!bad || bad.chunkEnd !== undefined)) {
    // 正常和异常尾部使用同一份完整 JSON；直接写套接字，避免 Node 补齐分块。
    const body = JSON.stringify(cases.receipt);
    res.setHeader("Transfer-Encoding", "chunked");
    res.flushHeaders();
    req.socket.end(Buffer.byteLength(body).toString(16) + "\r\n" + body + (bad?.chunkEnd ?? "\r\n0\r\n\r\n"));
    return;
  }
  if (bad?.trickle) {
    // 每次读取都未超时，但整次调用预算不能随收到字节不断延长。
    let chunks = 0;
    const timer = setInterval(() => {
      if (++chunks === 12) res.end(JSON.stringify(cases.receipt));
      else res.write(" ");
    }, 70);
    res.on("close", () => clearInterval(timer));
    return;
  }
  res.end(bad?.raw ?? JSON.stringify(bad?.body ?? (status !== 200 ? { error: "sensitive-test-data" }
    : at === "job" ? cases.receipt : cases.health)));
});
const sample = { address: await listen(mock), instance: cases.health.instance };
for (const lang of languages) {
  for (fault of [undefined, ...cases.errors]) {
    steps = [];
    const result = await consume(lang, fault?.trickle ? { ...sample, timeout: 0.35 } : sample, "call", "test-1", "echo", value);
    assert.deepEqual(steps, fault?.at === "probe" ? ["probe"] : fault?.at === "health" ? ["probe", "health"]
      : ["probe", "health", "PUT"], lang + " " + JSON.stringify(fault));
    if (fault) assert.equal(result.kind, fault.kind, lang + " " + JSON.stringify(fault));
    else assert.deepEqual(result, { result: expected });
  }
  // 服务端按号去重可能掩盖重发；强制首回执排队，直接检查轮询只查原单。
  fault = undefined;
  steps = [];
  polling = true;
  assert.deepEqual(await consume(lang, sample, "call", "test-1", "echo", value), { result: expected });
  assert.deepEqual(steps, ["probe", "health", "PUT", "probe", "health", "GET"], lang);
  polling = false;
}
console.log("共用请求、回执和 " + cases.errors.length + " 组异常响应通过");

const port = createServer();
const address = await listen(port);
await port[Symbol.asyncDispose]();
process.env.JR_HOME = file("home");
process.env.JR_INTEROP_USER = user;
process.env.JR_INTEROP_ADMIN = randomUUID();
const auth = { tokenEnv: "JR_INTEROP_USER", adminTokenEnv: "JR_INTEROP_ADMIN" };
const config = file("test.yaml");
await copyFile(join(distribution, "examples/plugins/count.mjs"), file("count.mjs"));
await writeFile(config, JSON.stringify({ listen: address, state: "snapshot.json", auth, init: {
  limits: { cpu: 1 }, plugins: {
    count: { module: "./count.mjs" }, echo: { module: "./echo.mjs" }, held: { module: "./echo.mjs", uses: { cpu: 1 } },
  },
} }));
await writeFile(file("echo.mjs"), `
  import { appendFileSync } from "node:fs";
  export default async (input, ctx) => {
    appendFileSync(new URL("calls", import.meta.url), JSON.stringify(input) + "\\n");
    if (input === "failed") ctx.fail("sensitive-test-data");
    if (input === "unconfirmed") {
      await ctx.save({ticket: 1});
      throw new Error("sensitive-test-data");
    }
    return input;
  };
`);
const service = await serve(config);
try {
  const connection = { address, instance: service.instance };
  const admin = await connect({ config, tokenEnv: auth.adminTokenEnv });
  await admin.manage("pause-limit", { name: "cpu" });
  const puts: { url: string; status?: number }[] = [];
  await using relay = createServer((req, res) => {
    const put: typeof puts[number] | undefined = req.method === "PUT" ? { url: req.url! } : undefined;
    if (put) puts.push(put);
    const upstream = request("http://" + address + req.url, {
      method: req.method, headers: req.headers, signal: AbortSignal.timeout(5000),
    }, reply => {
      if (put) {
        put.status = reply.statusCode;
        reply.resume();
        return res.destroy();
      }
      res.writeHead(reply.statusCode!, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const lost = { ...connection, address: await listen(relay) };
  const calls = async () => (await readFile(file("calls"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
  for (const lang of languages) {
    const other = lang === "py" ? "rs" : "py";
    const { id } = await consume(lang, connection, "demo");
    assert.equal(id, lang === "py" ? "python-quit" : "rust-quit");
    assert.deepEqual(await consume(other, connection, "wait", id), { status: "done", result: 2 });

    const job = "cross-" + lang;
    const before = lang === "py" ? 0 : (await calls()).length;
    const receipt = await consume(lang, connection, "submit", job, "echo", value);
    assert(["queued", "running", "done"].includes(String(receipt.status)));
    assert.deepEqual(await consume(other, connection, "wait", job), { status: "done", result: value });
    assert.deepEqual(await consume(other, connection, "call", job, "echo", value), { result: value });
    assert.equal((await consume(lang, connection, "submit", job, "echo", "sensitive-test-data")).kind, "conflict");
    assert.equal((await consume(lang, connection, "query", "missing")).kind, "not_found");
    assert.equal((await consume(lang, connection, "submit", "bad", "unknown", null)).kind, "input");
    assert.equal((await consume(lang, { ...connection, token: randomUUID() }, "query", job)).kind, "authorization");
    assert.equal((await consume(lang, { ...connection, instance: randomUUID() }, "submit", "wrong")).kind, "identity");
    assert.deepEqual((await calls()).slice(before), [value]);

    const interrupted = "lost-" + lang;
    assert.equal((await consume(lang, lost, "call", interrupted, "echo", null)).kind, "transport");
    assert.deepEqual(await consume(other, lost, "wait", interrupted), { status: "done", result: null });
    assert.deepEqual((await calls()).slice(before), [value, null]);

    const held = "held-" + lang;
    assert.equal((await consume(lang, connection, "submit", held, "held")).status, "queued");
    assert.equal((await consume(lang, connection, "interrupt", held)).kind, "interrupted");
    assert.equal((await consume(lang, { ...connection, timeout: 0.35 }, "wait", held)).kind, "timeout");
    assert.equal((await consume(other, connection, "query", held)).status, "queued");
    await admin.control(held, "pause");
    assert.equal((await consume(lang, connection, "wait", held)).status, "paused");
    await admin.control(held, "stop");
    assert.equal((await consume(lang, connection, "wait", held)).status, "cancelled");
    for (const status of ["failed", "unconfirmed"]) {
      const id = status + "-" + lang;
      assert.deepEqual(await consume(lang, connection, "call", id, "echo", status), { kind: "business", status });
      assert.equal((await consume(other, connection, "wait", id)).status, status);
    }
    assert.deepEqual((await calls()).slice(before), [value, null, "failed", "unconfirmed"]);
  }
  assert.deepEqual(puts, [{ url: "/jobs/lost-py", status: 200 }, { url: "/jobs/lost-rs", status: 200 }]);
  console.log("两个文档示例、双向续查、实际执行次数、首包丢失、鉴权、实例、停止等待、超时和业务状态通过");
} finally {
  await service.close();
}

// 由包外应用开启特性，Cargo 会把它合并到 jr-client 依赖的同版 serde_json。
await appendFile(file("rs/Cargo.toml"), 'serde_json = { version = "=1.0.154", features = ["arbitrary_precision"] }\n');
await build("rs", "cargo", "build", "--offline", "--bin", "consume");
fault = undefined;
assert.deepEqual(await consume("rs", sample, "call", "test-1", "echo", value), { result: expected });
console.log("Rust 消费方合并 arbitrary_precision 后仍按数字读取嵌套小数");
