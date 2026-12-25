import assert from "node:assert/strict";
import child from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Writable } from "node:stream";
import { tracks } from "../../plugins/extensions/audio-kit/actions.mjs";
import { board, measure } from "../../plugins/extensions/image-kit/actions.mjs";
import { pythonBinding } from "../../plugins/native-process/index.ts";
import { create, open, read } from "../../plugins/extensions/pick-board/actions.mjs";
import plot from "../../plugins/extensions/plot-kit/plot.mjs";
import { frames } from "../../plugins/extensions/video-kit/actions.mjs";

const [scenario, lab] = process.argv.slice(2);
assert.ok(lab && isAbsolute(lab), "需要测试创建的临时目录");
const work = join(lab, "work");
assert.equal(fs.realpathSync(process.cwd()), fs.realpathSync(work));
assert.equal(homedir(), join(lab, "home"));
assert.equal(process.env.JR_HOME, join(lab, "jr"));

function put(relative, contents) {
  const file = join(lab, relative);
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
  return file;
}

function inspectPythonLaunch() {
  child.execFile = (python, _args, _options, reply) => ({ stdin: new Writable({
    write(data, _, done) {
      reply(null, JSON.stringify({ python, packet: JSON.parse(data) }), "");
      done();
    },
  }) });
  syncBuiltinESMExports();
}

async function sharedPython() {
  inspectPythonLaunch();
  const shared = put("home/.config/jr/settings/.shared.yaml", "python: /shared/python\n");
  put("work/.jr-settings/.shared.yaml", "python: /directory/shared\n");
  put("work/.jr-settings/@just-run/video-kit/settings.yaml", "python: /directory/video\n");
  const video = put("home/.config/jr/settings/@just-run/video-kit/settings.yaml", "python: /video/python\n");
  const interpreter = async action => (await action({})).python;
  for (const action of [measure, tracks, plot]) assert.equal(await interpreter(action), "/shared/python");
  assert.equal(await interpreter(frames), "/video/python");
  fs.rmSync(video);
  assert.equal(await interpreter(frames), "/shared/python");
  fs.writeFileSync(video, "python: 42\n");
  await assert.rejects(frames({}), /user\/python.*type/);
  assert.equal(await interpreter(measure), "/shared/python");
  fs.writeFileSync(video, "python: /video/python\n");
  process.env.VIDEO_KIT_PYTHON = "/env/python";
  assert.equal(await interpreter(frames), "/env/python");
  delete process.env.VIDEO_KIT_PYTHON;
  fs.rmSync(video);
  fs.rmSync(shared);
  assert.equal(await interpreter(frames), process.platform === "win32" ? "python" : "python3");
}

async function boardSnapshot() {
  inspectPythonLaunch();
  const file = put("home/.config/jr/settings/@just-run/image-kit/settings.yaml", "python: /first/python\nquality: 67\n");
  const originalRead = fs.readFileSync;
  let changed = false;
  fs.readFileSync = (path, ...args) => {
    const data = originalRead(path, ...args);
    if (path === file && !changed) {
      changed = true;
      fs.writeFileSync(file, "python: /next/python\nquality: 81\n");
    }
    return data;
  };
  syncBuiltinESMExports();
  const input = { images: ["synthetic.png"] };
  assert.deepEqual(await board(input), { python: "/first/python", packet: { op: "board", input, quality: 67 } });
  assert.deepEqual(await board(input), { python: "/next/python", packet: { op: "board", input, quality: 81 } });
}

async function reusedPython() {
  const file = put("home/.config/jr/settings/@just-run/image-kit/settings.yaml", "python: 42\n");
  const spawn = child.spawn;
  const starts = [];
  child.spawn = (python, ...args) => {
    starts.push(python);
    // 观察实际启动参数，但即使选错也不执行任何解释器。
    return spawn(join(work, "missing-fixture-executable"), ...args);
  };
  syncBuiltinESMExports();
  const binding = pythonBinding(measure, { version: "test" });
  const defaults = binding.create(), another = binding.create();
  const missing = join(work, "missing-python");
  const explicit = pythonBinding(measure, { version: "test", python: missing }).create();
  const input = { images: ["synthetic.png"] };
  const notSent = { delivery: "not-sent" };
  try {
    await assert.rejects(defaults.action({ request: "-" }), /标准输入/);
    await assert.rejects(defaults.action(input), /user\/python.*type/);
    assert.deepEqual(starts, []);
    await assert.rejects(explicit.action(input), notSent);
    for (const [session, name] of [[defaults, "first"], [another, "second"]]) {
      fs.writeFileSync(file, JSON.stringify({ python: join(work, name) }));
      await assert.rejects(session.action(input), notSent);
    }
    assert.deepEqual(starts, [missing, join(work, "first"), join(work, "second")]);
  } finally {
    await Promise.all([defaults.close(), another.close(), explicit.close()]);
  }
}

async function pickBoard() {
  const config = put("home/.config/jr/settings/@just-run/pick-board/settings.yaml", "port: 42812\n");
  put("work/.jr-settings/@just-run/pick-board/settings.yaml", "port: 42813\n");
  const id = "a".repeat(22);
  const calls = [], starts = [];
  const listening = new Set();
  // 模拟端口未监听和启动就绪，不打开监听器。
  child.fork = (_, [port]) => {
    starts.push(port);
    listening.add("http://127.0.0.1:" + port);
    const worker = new EventEmitter();
    worker.unref = () => {};
    queueMicrotask(() => worker.emit("message", { port: Number(port) }));
    return worker;
  };
  syncBuiltinESMExports();
  globalThis.fetch = async (url, request) => {
    calls.push(url);
    const endpoint = new URL(url);
    if (endpoint.pathname === "/health") {
      if (!listening.has(endpoint.origin)) throw new Error("模拟未监听", { cause: { code: "ECONNREFUSED" } });
      return Response.json({ service: "pick-board/1" });
    }
    assert.equal(request.method, "POST");
    assert.match(JSON.parse(request.body).mapFile, /pick-board\.json$/);
    return Response.json({ id, pid: 42 });
  };
  const user = "http://127.0.0.1:42812";
  const created = await create({ items: ["合成"], outDir: "batch" });
  assert.equal(created.url, user + "/b/" + id + "/");
  assert.deepEqual(starts, ["42812"]);
  assert.deepEqual(calls.splice(0), [user + "/health", user + "/health", user + "/register"]);

  process.env.PICK_BOARD_PORT = "42814";
  const env = "http://127.0.0.1:42814";
  listening.add(env);
  const mapFile = created.mapFile;
  const opened = await open({ mapFile });
  assert.equal(opened.url, env + "/b/" + id + "/");
  fs.writeFileSync(config, "python: [\n");
  assert.equal(read({ mapFile }).batchId, opened.batchId);
  assert.deepEqual(read({ mapFile, view: "regions" }).images, []);
  assert.deepEqual(starts, ["42812"]);
  assert.deepEqual(calls, [env + "/health", env + "/register"]);
}

const scenarios = { sharedPython, boardSnapshot, reusedPython, pickBoard };
assert.ok(Object.hasOwn(scenarios, scenario), "未知媒体设置测试场景");
await scenarios[scenario]();
