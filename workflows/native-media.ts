// node workflows/native-media.ts [次数]；用同一合成样本核对输出后再读耗时。
import assert from "node:assert/strict";
import { ChildProcess, execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { createLifecycle } from "../packages/runtime/lifecycle.ts";
import { createRuntime, type Json } from "../packages/runtime/runtime.ts";
import { pythonBinding, type PythonAction } from "../plugins/native-process/index.ts";
import { object } from "../src/model.ts";

const n = Number(process.argv[2] ?? 3);
assert(Number.isSafeInteger(n) && n >= 2);
await using tmp = await mkdtempDisposable(join(tmpdir(), "jr native-"));
const at = (name: string) => join(tmp.path, name);
process.env.MPLCONFIGDIR = at("mpl");
const plugins = resolve(import.meta.dirname, "../plugins");
const adapter = await readFile(join(plugins, "native-process/python.mjs"), "utf8");
const file = at("声画.mkv");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=64x48:r=10:d=0.3",
  "-f", "lavfi", "-i", "sine=r=8000:d=0.3", "-c:v", "ffv1", "-c:a", "pcm_s16le", file], { windowsHide: true });
const pixel = at("原像素.ppm");
await writeFile(pixel, "P3\n2 1\n255\n255 0 0 0 0 255\n");

// 只观察此工作流在计时窗口内创建的直系子进程，不把 ffprobe 等后代算作 Python。
const launches = channel("child_process");
function sampleRss(pid: number) {
  const opts = { windowsHide: true, encoding: "utf8" } as const;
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
      return readFile(String(r.images[0].file));
    } },
  { kit: "image", name: "measure", input: i => ({ images: [pixel], points: [[i % 2, 0]] }),
    bad: { images: [] }, reason: /images/,
    check(r, i) {
      assert(Array.isArray(r.items) && object(r.items[0]));
      const { points } = r.items[0];
      assert(Array.isArray(points) && object(points[0]));
      assert.deepEqual(points[0].rgba, i % 2 ? [0, 0, 255, 255] : [255, 0, 0, 255]);
    } },
  { kit: "plot", name: "default", input: (i, outDir) => ({ kind: "heatmap", data: [[i % 2, 2], [3, 4]], outDir }),
    bad: { kind: "heatmap", data: [[1]], outDir: tmp.path }, reason: /绘图失败/,
    async check(r) {
      assert.equal(r.status, "saved");
      const png = await readFile(String(r.image));
      assert.equal(png.subarray(1, 4).toString(), "PNG");
      return png;
    } },
];

for (const { kit, name, input, bad, reason, check } of samples) {
  const dir = join(plugins, kit + "-kit");
  assert.equal(await readFile(join(dir, "python.mjs"), "utf8"), adapter, kit + "：请同步 python.mjs");
  const mod = await import(pathToFileURL(join(dir, kit === "plot" ? "plot.mjs" : "actions.mjs")).href);
  const tool: ReturnType<PythonAction["bindPython"]> & PythonAction = mod[name];
  const expected: unknown[] = [];
  for (const reuse of [false, true]) {
    const app = createLifecycle({ kit: pythonBinding(tool, { version: "sample" }) });
    const lease = reuse ? await app.acquire("kit", { holder: "media" }) : undefined;
    const runtime = createRuntime({ plugins: { sample: lease?.value.action ?? tool } });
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
        const result = await runtime.call("sample", data);
        times.push(performance.now() - start);
        assert(object(result));
        const bytes = await check(result, i);
        const normalized = JSON.parse(JSON.stringify(result, (_, value) => {
          if (typeof value !== "string" || !isAbsolute(value)) return value;
          const path = relative(outDir, value);
          return path === ".." || path.startsWith(".." + sep) || isAbsolute(path) ? value : "<out>/" + path;
        }));
        if (reuse) assert.deepEqual([normalized, bytes], expected[i]);
        else expected.push([normalized, bytes]);
      }
      launches.unsubscribe(track);
      const pid = lease?.value.pid;
      const sent = children.reduce((n, p) => n + (p.stdin as Socket).bytesWritten, 0);
      const received = children.reduce((n, p) => n + (p.stdout as Socket).bytesRead, 0);
      assert.equal(children.length, reuse ? 1 : n);
      assert(sent > 0 && received > 0);
      const warm = times.slice(1).sort((a, b) => a - b);
      const rss = pid ? sampleRss(pid) : 0;
      assert(!reuse || rss > 0);
      console.log({ kit, reuse, n, starts: children.length, sent, received, coldMs: +times[0].toFixed(2),
        nextMedianMs: +warm[Math.floor(warm.length / 2)].toFixed(2), maxNextMs: +warm.at(-1)!.toFixed(2),
        totalMs: +times.reduce((a,b) => a+b).toFixed(2), idleMiB: +(rss / 2 ** 20).toFixed(1) });
      // Runtime 可包装错误；在插件边界对照原诊断和退出码。
      const call = lease?.value.action ?? tool;
      await assert.rejects(call(bad), (e: unknown) => {
        assert(e instanceof Error && "exitCode" in e && "stderr" in e && typeof e.stderr === "string");
        assert.equal(e.exitCode, 1);
        assert.match(e.stderr, reason);
        const detail = [e.message, e.stderr];
        if (reuse) assert.deepEqual(detail, expected[n]);
        else expected.push(detail);
        return true;
      });
      assert.equal(lease?.value.pid, pid);
    } finally {
      launches.unsubscribe(track);
      await runtime.close();
      await app.close();
    }
    assert.equal(lease?.value.pid, undefined);
  }
}
