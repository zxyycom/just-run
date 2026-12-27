// bun run just-run measure-native-process；通过测量动作隔离用户设置，用同一合成样本核对输出后再读耗时。
import assert from "node:assert/strict";
import { ChildProcess, execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createLifecycle } from "@just-run/runtime/lifecycle";
import { createRuntime, type Json } from "@just-run/runtime/runtime";
import { pythonBinding, type PythonAction } from "../index.ts";
import { object } from "@just-run/contracts/values";

const n = Number(process.argv[2] ?? 3);
assert(process.argv.length <= 3 && Number.isSafeInteger(n) && n >= 2, "用法：node plugins/native-process/benchmarks/native-media.ts [次数]，次数为不小于 2 的整数");
await using tmp = await mkdtempDisposable(join(tmpdir(), "jr native-"));
const at = (name: string) => join(tmp.path, name);
process.env.MPLCONFIGDIR = at("mpl");
const plugins = resolve(import.meta.dirname, "../..");
const file = at("声画.mkv");
const pixel = at("原像素.ppm");

// 只观察本次测量在计时窗口内创建的直系子进程，不把 ffprobe 等后代算作 Python。
const launches = channel("child_process");
function sampleRss(pid: number) {
  const opts = { windowsHide: true, encoding: "utf8", timeout: 10_000 } as const;
  if (process.platform === "win32") {
    return Number(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-Process -Id $env:JR_SAMPLE_PID).WorkingSet64"], { ...opts, env: { ...process.env, JR_SAMPLE_PID: String(pid) } }));
  }
  return Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], opts)) * 1024;
}

type Sample = {
  kit: string; name: string; input(i: number, outDir: string): Json; bad: Json; reason: RegExp;
  check(result: Record<string, Json>, i: number): Promise<Buffer> | void;
};
const samples: Sample[] = [
  { kit: "audio", name: "tracks", input: () => ({ file }), bad: {}, reason: /file/,
    check(r) {
      assert(Array.isArray(r.tracks) && r.tracks.length === 1 && object(r.tracks[0]));
      assert.equal(r.tracks[0].sampleRate, 8000);
    } },
  { kit: "video", name: "frames", input: (i, outDir) => ({ file, indices: [i % 2], outDir }),
    bad: { file, indices: [-1] }, reason: /indices|帧/,
    check(r, i) {
      assert(Array.isArray(r.images) && r.images.length === 1 && object(r.images[0]));
      assert.equal(r.images[0].time, (i % 2) / 10);
      assert(typeof r.images[0].file === "string");
      return readFile(r.images[0].file);
    } },
  { kit: "image", name: "measure", input: i => ({ images: [pixel], points: [[i % 2, 0]] }),
    bad: { images: [] }, reason: /images/,
    check(r, i) {
      assert(Array.isArray(r.items) && r.items.length === 1 && object(r.items[0]));
      const { points } = r.items[0];
      assert(Array.isArray(points) && points.length === 1 && object(points[0]));
      assert.deepEqual(points[0].rgba, i % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255]);
    } },
  { kit: "plot", name: "default", input: (i, outDir) => ({ kind: "heatmap", data: [[i % 2, 2], [3, 4]], outDir }),
    bad: { kind: "heatmap", data: [[1]], outDir: tmp.path }, reason: /绘图失败/,
    async check(r) {
      assert.equal(r.status, "saved");
      assert(typeof r.image === "string");
      const png = await readFile(r.image);
      assert.deepEqual(png.subarray(0, 8), Buffer.from("89504e470d0a1a0a", "hex"));
      return png;
    } },
];

function pythonAction(value: unknown): asserts value is ReturnType<PythonAction["bindPython"]> & PythonAction {
  assert(typeof value === "function" &&
    "command" in value && typeof value.command === "function" &&
    "bindPython" in value && typeof value.bindPython === "function", "媒体动作需要 command 和 bindPython");
}

// 先核对全部副本，避免较晚的差异让前面的测量看似有效。
const adapter = await readFile(join(plugins, "native-process/python.mjs"));
for (const { kit } of samples) {
  const copy = join(plugins, "extensions", kit + "-kit", "python.mjs");
  assert((await readFile(copy)).equals(adapter), copy + " 与源不一致，请在仓库根运行 bun run sync:media-python");
}
execFileSync("ffmpeg", [
  "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=10:d=0.3",
  "-f", "lavfi", "-i", "sine=r=8000:d=0.3", "-c:v", "ffv1", "-c:a", "pcm_s16le", file,
], { windowsHide: true, timeout: 30_000 });
await writeFile(pixel, "P3\n2 1\n255\n255 0 0 0 0 255\n");

for (const { kit, name, input, bad, reason, check } of samples) {
  const dir = join(plugins, "extensions", kit + "-kit");
  const mod = await import(pathToFileURL(join(dir, kit === "plot" ? "plot.mjs" : "actions.mjs")).href);
  const tool: unknown = mod[name];
  pythonAction(tool);
  const binding = pythonBinding(tool, { version: "sample" });
  const expected: unknown[] = [];
  for (const reuse of [false, true]) {
    await using cleanup = new AsyncDisposableStack();
    const app = createLifecycle({ kit: binding });
    cleanup.defer(() => app.close());
    const lease = reuse ? await app.acquire("kit", { holder: "media" }) : undefined;
    const runtime = createRuntime({ plugins: { sample: lease?.value.action ?? tool } });
    cleanup.defer(() => runtime.close());
    const children: ChildProcess[] = [];
    const track = (m: unknown) => {
      if (object(m) && m.process instanceof ChildProcess) children.push(m.process);
    };
    const times: number[] = [];
    try {
      launches.subscribe(track);
      for (let i = 0; i < n; i++) {
        const outDir = at(kit + Number(reuse) + "-" + i);
        const data = input(i, outDir);
        const start = performance.now();
        const result = await runtime.call("sample", data, { signal: AbortSignal.timeout(60_000) });
        times.push(performance.now() - start);
        assert(object(result));
        const bytes = await check(result, i);
        const normalized: unknown = JSON.parse(JSON.stringify(result, (_, value: unknown) => {
          if (typeof value !== "string" || !isAbsolute(value)) return value;
          const path = relative(outDir, value);
          return path === ".." || path.startsWith(".." + sep) || isAbsolute(path) ? value : "<out>/" + path;
        }));
        if (reuse) assert.deepEqual([normalized, bytes], expected[i]);
        else expected.push([normalized, bytes]);
      }
    } finally {
      launches.unsubscribe(track);
    }
    assert.equal(children.length, reuse ? 1 : n);
    let sentBytes = 0, receivedBytes = 0;
    for (const { stdin, stdout } of children) {
      assert(stdin instanceof Socket && stdout instanceof Socket, "需要可读取字节计数的子进程管道");
      sentBytes += stdin.bytesWritten;
      receivedBytes += stdout.bytesRead;
    }
    assert(sentBytes > 0 && receivedBytes > 0);
    const warm = times.slice(1).sort((a, b) => a - b);
    const middle = Math.floor(warm.length / 2);
    const median = (warm[middle] + warm[Math.floor((warm.length - 1) / 2)]) / 2;
    const pid: number | undefined = lease?.value.pid;
    const rss = pid ? sampleRss(pid) : 0;
    assert(!reuse || rss > 0);
    console.log({
      kit, reuse, n, starts: children.length, sentBytes, receivedBytes, coldMs: +times[0].toFixed(2),
      nextMedianMs: +median.toFixed(2), maxNextMs: +warm[warm.length - 1].toFixed(2),
      totalMs: +times.reduce((a, b) => a + b).toFixed(2), idleMiB: +(rss / 2 ** 20).toFixed(1),
    });
    // Runtime 可包装错误；在插件边界对照原诊断和退出码。
    const call = lease?.value.action ?? tool;
    await assert.rejects(call(bad, { signal: AbortSignal.timeout(60_000) }), (e: unknown) => {
      assert(e instanceof Error && "exitCode" in e && "stderr" in e && typeof e.stderr === "string");
      assert.equal(e.exitCode, 1);
      assert.match(e.stderr, reason);
      const detail = [e.message, e.stderr];
      if (reuse) assert.deepEqual(detail, expected[n]);
      else expected.push(detail);
      return true;
    });
    assert.equal(lease?.value.pid, pid);
    await cleanup.disposeAsync();
    assert.equal(lease?.value.pid, undefined);
  }
}
