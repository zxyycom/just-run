// 从干净的使用方串联公开动作。运行条件见 docs/testing/integrations.md。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { openProject } from "../../plugins/runtime/project.ts";
import { object } from "../../plugins/contracts/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "media tools-"));
process.env.JR_HOME = join(lab.path, "home");
const at = (name: string) => join(lab.path, name);
const kit = (name: string) => resolve(import.meta.dirname, "../../plugins/extensions", name + "-kit/jr.yaml");
await writeFile(at("jr.yaml"), JSON.stringify({
  plugins: { image: kit("image"), video: kit("video"), audio: kit("audio"), plot: kit("plot") },
}));
const file = at("声画.mkv");
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=128x96:rate=25:duration=1",
  "-f", "lavfi", "-i", "sine=frequency=500:sample_rate=8000:duration=0.5",
  "-af", "adelay=480:all=1", "-c:v", "ffv1", "-c:a", "pcm_s16le", file], {
  cwd: lab.path, windowsHide: true, timeout: 30_000,
});

function frame(value: unknown) {
  assert(object(value) && typeof value.id === "string" && typeof value.file === "string" && typeof value.time === "number");
  return { id: value.id, file: value.file, time: value.time };
}

function bounds(value: unknown): number[] {
  assert(Array.isArray(value) && value.length === 2 && value.every(Number.isFinite));
  return value;
}

const jr = await openProject(at("jr.yaml"));
try {
  const flow = await jr.call("image.flow", {
    images: { "$video.frames": { file, indices: [1, 2, 3, 4], outDir: at("frames") } },
    grid: [2, 1], step: 0, outDir: at("flow"),
  });
  assert.ok(object(flow) && Array.isArray(flow.pairs));
  const pairs = flow.pairs.map((pair: unknown) => {
    assert.ok(object(pair) && Array.isArray(pair.regions));
    return { from: frame(pair.from), to: frame(pair.to), regions: pair.regions };
  });
  assert.deepEqual(pairs.map(p => [p.from.time, p.to.time, p.regions.length]),
    [[0.04, 0.08, 2], [0.08, 0.12, 2], [0.12, 0.16, 2]]);
  const frames = [pairs[0].from, ...pairs.map(p => p.to)];
  assert.ok(typeof flow.upstreamReceiptFile === "string");
  const receipt: unknown = JSON.parse(await readFile(flow.upstreamReceiptFile, "utf8"));
  assert.ok(object(receipt) && typeof receipt.source === "string" && Array.isArray(receipt.images));
  assert.equal(relative(file, receipt.source), "");
  assert.deepEqual(receipt.images.map(frame), frames);
  assert.equal(new Set(frames.map(f => f.file)).size, 4);
  assert.deepEqual(pairs.map(p => p.from), frames.slice(0, 3));
  // 不在使用方重排或转矩阵；Plot 直接消费四帧的分区长表。
  const heat = await jr.call("plot.plot", {
    kind: "heatmap", data: flow, select: "series", outDir: at("motion"),
  });
  assert.ok(object(heat) && heat.status === "saved");
  assert.deepEqual(bounds(heat.x).map(t => Math.round(t * 1000)), [20, 140]);
  assert.deepEqual(heat.y, [0.5, 2.5]);

  // 请求 590 ms 时实际显示 560 ms 的帧；480 ms 后正弦起声，应早约 80 ms。
  const select = "channels.0.spectrumFile";
  const partial = await jr.call("plot.plot", {
    kind: "spectrogram", outDir: lab.path, select,
    source: { "$audio.measure": {
      file, channel: 0, start: 0.25, end: 0.75, spectrum: true, outDir: at("samples"),
      contact: { "$video.frames": { file, times: [0.59], outDir: at("contact") } },
    } },
  });
  assert.ok(object(partial) && partial.status === "partial" && object(partial.data));
  assert.ok(typeof partial.error === "string");
  assert.ok(partial.error.includes(basename(lab.path)), partial.error);
  const sync = partial.data.sync;
  assert.ok(object(sync) && sync.contactTime === 0.56 && typeof sync.deltaMs === "number");
  assert.ok(Math.abs(sync.deltaMs + 80) < 1, `声画时差：${sync.deltaMs} ms`);
  // 首次因出图目录已存在而失败。移走合成原片，重绘只能消费保留的频谱。
  await rename(file, at("移走.mkv"));
  const plot = await jr.call("plot.plot", {
    kind: "spectrogram", data: partial.data, select, outDir: at("chart"),
  });
  assert.ok(object(plot) && plot.status === "saved" && typeof plot.image === "string");
  const png = await readFile(plot.image);
  assert.deepEqual(png.subarray(0, 8), Buffer.from("89504e470d0a1a0a", "hex"));
  // 40 ms 窗、20 ms 步长，完整窗起点从 0.25 到 0.71 秒。
  const [start, end] = bounds(plot.x);
  assert.ok(0.2 < start && start <= 0.25);
  assert.ok(0.71 <= end && end < 0.75);
  assert.ok(bounds(plot.y)[1] >= 4000);
  console.log("通过：四帧三对分区位移与热图、音画时差、保留数据后重绘声谱。");
} finally {
  await jr.close();
}
