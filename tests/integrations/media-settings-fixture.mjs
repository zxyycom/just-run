import assert from "node:assert/strict";
import child from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { tracks } from "../../plugins/extensions/audio-kit/actions.mjs";
import { board, locate, measure, revisit } from "../../plugins/extensions/image-kit/actions.mjs";
import { pythonBinding } from "../../plugins/native-process/index.ts";
import { pythonAction } from "../../plugins/native-process/python.mjs";
import { create, open, read } from "../../plugins/extensions/pick-board/actions.mjs";
import { feedback } from "../../plugins/extensions/pick-board/model.mjs";
import { update } from "../../plugins/extensions/pick-board/store.mjs";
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

function policy(actions) {
  fs.copyFileSync(new URL("./media-settings-policy.mjs", import.meta.url), join(lab, "jr/policy.mjs"));
  put("jr/jr.yaml", JSON.stringify({ exports: { actions } }));
}

function inspectPythonLaunch() {
  child.execFile = (python, _args, _options, reply) => ({ stdin: new Writable({
    write(data, _, done) {
      reply(null, Buffer.from(JSON.stringify({ python, packet: JSON.parse(data) })), "");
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

async function requestedSettings() {
  inspectPythonLaunch();
  put("work/jr.yaml", "exports: {actions: {findPython: ./missing.mjs}}\n");
  policy({ findPython: "./policy.mjs#constant", quality: "./policy.mjs#quality" });
  put("home/.config/jr/settings/.shared.yaml", "python: {$findPython: /global/python}\n");
  put("jr/settings/@just-run/image-kit/settings.jr/quality.yaml", "provides: [quality]\nload: each\nrun: {$quality: {}}\n");
  for (const action of [tracks, frames, plot, measure, locate, revisit]) {
    assert.equal((await action({})).python, "/global/python");
  }
  const input = { images: ["synthetic.png"] };
  const explicit = { ...input, output: { quality: 90 } };
  assert.deepEqual((await board(explicit)).packet, { op: "board", input: explicit });
  const presets = { print: { output: { quality: 77 } } };
  for (const preset of ["codex", "print", ["print", "review"], ["review", "print"]]) {
    assert.equal((await board({ ...input, presets, preset })).packet.quality, undefined);
  }
  put("work/jobs/board.yaml", "images: {$unused: {}}\npreset: codex\n");
  const { packet } = await board({ request: "jobs/board.yaml" }, {
    cli: { cwd: work }, call: () => assert.fail("请求文件不能触发槽位"),
  });
  assert.equal(packet.quality, undefined);
  assert.deepEqual(packet.input, { images: { $unused: {} }, preset: "codex", baseDir: join(work, "jobs") });
  // 若非拼版动作或显式质量触发了请求，首个默认值就不再是 61。
  assert.deepEqual(await board(input), { python: "/global/python", packet: { op: "board", input, quality: 61 } });
  assert.equal((await board({ ...input, preset: "review", presets })).packet.quality, 62);
}

async function boardSnapshot() {
  inspectPythonLaunch();
  policy({ both: "./policy.mjs#both" });
  put("jr/settings/@just-run/image-kit/settings.jr/both.yaml",
    "provides: [python, quality]\nload: each\nrun: {$both: {identify: true}}\n");
  const input = { images: ["synthetic.png"] };
  for (const quality of [61, 62]) {
    assert.deepEqual(await board(input), { python: "/python/" + quality, packet: { op: "board", input, quality } });
  }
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
    fs.writeFileSync(file, "python: 42\n");
    await assert.rejects(defaults.action(input), notSent);
    assert.deepEqual(starts, [missing, join(work, "first"), join(work, "second"), join(work, "first")]);
  } finally {
    await Promise.all([defaults.close(), another.close(), explicit.close()]);
  }
}

async function cancelledSelection() {
  const gate = Promise.withResolvers();
  const entry = new URL("./unused.py", import.meta.url);
  let reads = 0;
  const tool = pythonAction({
    kit: "test", entry,
    settings: async () => ++reads === 1 ? gate.promise : { python: join(work, "chosen") },
  });
  const waitingForQuality = pythonAction({
    kit: "test", entry, packetFields: () => ["quality"], settings: () => gate.promise,
  });
  const starts = [];
  child.spawn = python => { starts.push(python); throw Error("不启动真实进程"); };
  syncBuiltinESMExports();
  const session = pythonBinding(tool, { version: "test" }).create();
  const stop = new AbortController();
  const notSent = { delivery: "not-sent" };
  try {
    const standalone = assert.rejects(waitingForQuality({}, { signal: stop.signal }), { name: "AbortError" });
    const cancelled = assert.rejects(session.action({}, { signal: stop.signal }), { name: "AbortError" });
    const queued = assert.rejects(session.action({}), notSent);
    assert.equal(reads, 1);
    assert.equal(session.busy, true);
    stop.abort();
    await Promise.all([standalone, cancelled, queued]);
    gate.resolve({ python: join(work, "stale") });
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(session.action({}), notSent);
    assert.equal(reads, 2);
    assert.deepEqual(starts, [join(work, "chosen"), join(work, "chosen")]);
  } finally {
    stop.abort();
    gate.resolve({});
    await session.close();
  }
}

async function standaloneFields() {
  const gate = Promise.withResolvers();
  const writes = [];
  let reads = 0;
  child.execFile = (_, args, options, reply) => {
    const stdout = new PassThrough();
    const stdin = new Writable({
      write(data, _, done) { writes.push(JSON.parse(data)); done(); },
    });
    queueMicrotask(() => {
      const deferred = args.includes("--deferred");
      const output = deferred ? Buffer.from("?{}") : Buffer.from([34, 255, 34]);
      if (deferred) {
        stdout.write(output.subarray(0, 1));
        stdout.write(output.subarray(1));
      }
      reply(null, options.encoding === "buffer" ? output : output.toString(), "");
    });
    return { stdin, stdout };
  };
  syncBuiltinESMExports();
  const tool = pythonAction({
    kit: "test", entry: new URL("./unused.py", import.meta.url),
    wrap: run => (input, ctx) => run(input, ctx, input.defer ? ["quality"] : undefined),
    settings: fields => {
      if (fields.includes("python")) return { python: "fixed" };
      reads++;
      return gate.promise;
    },
  });
  await assert.rejects(tool({ defer: true }), /JSON/);
  assert.equal(reads, 1);
  gate.resolve({ quality: 75 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1, "进程结束后不能再写迟到的补值");
  await assert.rejects(tool({}), /JSON/);
}

// 只替换进程，每次 write 交付一帧，响应仍经 stdout 进入真实队列。
function simulateWorker(onFrame) {
  child.spawn = python => {
    const worker = new EventEmitter();
    worker.stdout = new PassThrough();
    worker.stderr = new PassThrough();
    worker.stdin = new Writable({
      write(data, _, done) {
        const send = reply => queueMicrotask(() => worker.stdout.write(JSON.stringify(reply) + "\n"));
        onFrame(JSON.parse(data), send, python);
        done();
      },
      final(done) { queueMicrotask(() => worker.emit("close", 0)); done(); },
    });
    queueMicrotask(() => worker.stdout.write('["ready",42]\n'));
    return worker;
  };
  syncBuiltinESMExports();
}

async function queuedSettings() {
  simulateWorker(([id, packet], send, python) => send([id, 0, "", [python, packet.quality]]));
  for (const mode of ["explicit", "default", "retry"]) {
    const first = Promise.withResolvers();
    const reads = [];
    const tool = pythonAction({
      kit: "test", entry: new URL("./unused.py", import.meta.url),
      packetFields: input => input.explicit ? [] : ["quality"],
      settings: async fields => {
        reads.push(fields);
        if (reads.length === 1) return first.promise;
        if (fields.includes("python")) return { python: "retry" };
        return { quality: 72 };
      },
    });
    const session = pythonBinding(tool, { version: "test" }).create();
    const head = session.action({ explicit: mode === "explicit" });
    const next = session.action({});
    try {
      await new Promise(resolve => setImmediate(resolve));
      const initial = mode === "explicit" ? ["python"] : ["python", "quality"];
      assert.deepEqual(reads, [initial, ["quality"]]);
      if (mode === "retry") {
        first.reject(Error("首次取值失败"));
        await assert.rejects(head, /首次取值失败/);
        assert.deepEqual(await next, ["retry", 72]);
        assert.deepEqual(reads, [initial, ["quality"], ["python"]]);
      } else {
        first.resolve({ python: "chosen", quality: 71 });
        assert.deepEqual(await head, ["chosen", mode === "explicit" ? null : 71]);
        assert.deepEqual(await next, ["chosen", 72]);
        assert.deepEqual(reads, [initial, ["quality"]]);
      }
    } finally {
      first.resolve({ python: "cleanup" });
      await Promise.allSettled([head, next]);
      await session.close();
    }
  }
}

async function deferredQueue() {
  const gate = Promise.withResolvers();
  const loading = Promise.withResolvers();
  const frames = [];
  let opens = 0;
  simulateWorker(([id, packet, mode], send) => {
    frames.push(mode ?? packet.input?.key ?? packet.quality);
    if (!mode) return send([id, 0, "", packet.quality ?? packet.input.key]);
    send([id, "fields"]);
    if (packet.input.early) send([id, 0, "", "premature"]);
  });
  const tool = pythonAction({
    kit: "test", entry: new URL("./unused.py", import.meta.url),
    wrap: run => (input, ctx) => run(input, ctx, input.key ? undefined : ["quality"]),
    openSettings() {
      opens++;
      return fields => {
        assert.deepEqual(fields, ["quality"]);
        if (opens === 2) loading.resolve();
        return gate.promise;
      };
    },
  });
  const input = { name: "测试拼版图" };
  const request = JSON.stringify([1, { input }, "deferred"]) + "\n";
  const supplement = JSON.stringify([1, { quality: 75 }]) + "\n";
  const limit = Buffer.byteLength(request + supplement);
  const command = tool.command;
  tool.command = worker => ({ ...command(worker), maxBuffer: limit });
  const session = pythonBinding(tool, { version: "test", python: "fixed" }).create();
  try {
    // 请求补值后未等待答复就发来的最终帧不能让下一项提前交付。
    await Promise.all([
      assert.rejects(session.action({ early: true }), { delivery: "unknown" }),
      assert.rejects(session.action({ key: "B" }), { delivery: "not-sent" }),
    ]);
    assert.equal(opens, 1);
    const stop = new AbortController();
    const cancelled = assert.rejects(session.action({}, { signal: stop.signal }), { name: "AbortError" });
    const next = session.action({ key: "C" });
    await loading.promise;
    stop.abort();
    await cancelled;
    assert.equal(await next, "C");
    assert.equal(opens, 2);
    gate.resolve({ quality: 75 });
    // 一个请求的首帧和补值帧共同计入在途字节，包含 UTF-8 和两个换行。
    assert.equal(await session.action(input), 75);
    await assert.rejects(session.action({ name: input.name + "!" }), { delivery: "unknown" });
    assert.equal(await session.action(input), 75);
    assert.deepEqual(frames, ["deferred", "deferred", "C", "deferred", 75, "deferred", "deferred", 75]);
  } finally {
    gate.resolve({});
    await session.close();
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
  const stop = new AbortController();
  const cancelled = create({ items: ["合成"], outDir: "cancelled" }, { signal: stop.signal });
  stop.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(fs.existsSync(join(work, "cancelled")), false);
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
  assert.deepEqual((await read({ mapFile, view: "regions" })).images, []);
  assert.deepEqual(starts, ["42812"]);
  assert.deepEqual(calls, [env + "/health", env + "/register"]);

  delete process.env.PICK_BOARD_PORT;
  policy({ pickPort: "./policy.mjs#constant", findPython: "./policy.mjs#constant" });
  fs.writeFileSync(config, "port: {$pickPort: 42815}\npython: {$unused: {}}\n");
  const file = put("work/example.png", "fixture");
  const batch = await create({ items: [{ file }] });
  assert.equal(batch.url, "http://127.0.0.1:42815/b/" + id + "/");
  const point = { id: "p", type: "point", image: 0, x: 0, y: 0, note: "点注" };
  await update(batch.mapFile, batch, "user", (state, version) =>
    feedback(state, version, [{ group: "G01", item: "M01", annotations: [point] }]));
  const register = new AbortController();
  const fetch = globalThis.fetch;
  globalThis.fetch = async (url, request) => {
    const response = await fetch(url, request);
    if (request.method === "POST") register.abort();
    return response;
  };
  await assert.rejects(open({ mapFile: batch.mapFile }, { signal: register.signal }), { name: "AbortError" });
  fs.writeFileSync(config, "port: {$unused: {}}\npython: {$findPython: /pick/python}\n");
  const image = { id: "M01-A1", file, point: [0, 0] };
  let output = [image];
  child.execFile = (python, args, options, reply) => {
    assert.equal(python, "/pick/python");
    assert.match(args.at(-1), /regions\.py$/);
    return { stdin: new Writable({
      write(data, _, done) {
        assert.deepEqual(JSON.parse(data).regions, [
          { id: image.id, file, annotation: { type: "point", x: 0, y: 0 } },
        ]);
        reply(null, JSON.stringify(output), "");
        done();
      },
    }) };
  };
  syncBuiltinESMExports();
  const regions = () => read({ mapFile: batch.mapFile, view: "regions" });
  assert.deepEqual((await regions()).images, [image]);
  output = [{ ...image, file: "wrong.png" }];
  await assert.rejects(regions(), /原图不符/);
}

const scenarios = {
  sharedPython, requestedSettings, boardSnapshot, reusedPython, cancelledSelection, standaloneFields,
  queuedSettings, deferredQueue, pickBoard,
};
assert.ok(Object.hasOwn(scenarios, scenario), "未知媒体设置测试场景");
await scenarios[scenario]();
