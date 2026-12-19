import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import test from "node:test";
import { frames, clip } from "../actions.mjs";

function source(dir) {
  // 四个灰阶，显示时点 0、40、160、200 ms；音轨迟 120 ms，容器时间从 4 s 开始。
  const file = join(dir, "变帧 率.mkv");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i",
    "nullsrc=s=16x16:r=25:d=0.16,geq=lum='32+48*N':cb=128:cr=128,setpts='if(lt(N,2),N,N+2)'",
    "-itsoffset", "0.12", "-f", "lavfi", "-i", "sine=r=8000:d=0.2",
    "-fps_mode", "passthrough", "-c:v", "ffv1", "-c:a", "pcm_s16le", "-output_ts_offset", "4", file]);
  return file;
}

function packetTimes(file) {
  const {packets} = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries",
    "packet=codec_type,pts_time", "-of", "json", file]));
  const times = kind => packets.filter(p => p.codec_type === kind).map(p => Math.round(p.pts_time * 1000));
  return { video: times("video"), audio: times("audio") };
}

test("变帧率按显示时点找帧，重复请求共用原帧，前后邻帧含末帧", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "video-kit-"));
  source(dir.path);
  const request = join(dir.path, "frames.yaml");
  writeFileSync(request, "file: 变帧 率.mkv\ntimes: [0.21, 0.12, 0.04]\nneighbors: 1\noutDir: 取帧");
  const {origin, images, mappings, intervals} = await frames({request});
  assert.equal(origin, 4);
  assert.deepEqual(images.map(i => i.time), [0, 0.04, 0.16, 0.2]);
  assert.deepEqual(intervals, [0.04, 0.12, 0.04]);
  assert.equal(new Set(images.map(i => i.id)).size, 4);
  assert.deepEqual(mappings.map(m => [m.requested, m.index, m.time, m.id]), [
    [0.21, 3, 0.2, images[3].id], [0.12, 1, 0.04, images[1].id], [0.04, 1, 0.04, images[1].id],
  ]);
  assert.ok(images.every(i => isAbsolute(i.file)));
  // 一次解出回执所指的四张图。允许视频范围到全范围的灰度转换，但不能串帧。
  const pngs = images.map(i => readFileSync(i.file));
  const gray = execFileSync("ffmpeg", ["-v", "error", "-f", "image2pipe", "-c:v", "png", "-i", "pipe:0",
    "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"], { input: Buffer.concat(pngs) });
  assert.equal(gray.length, 4 * 16 * 16);
  for (const [i, level] of [32, 80, 128, 176].entries()) {
    assert.ok(Math.abs(gray[i * 16 * 16] - level) < 16, `灰阶与第 ${i} 帧不符`);
  }
  await assert.rejects(frames({request}), /outDir.*已存在/);
  assert.deepEqual(readFileSync(images[3].file), pngs[3]);
});

test("半开窗口不取终点，原速切片保留轨间偏移", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "video-kit-"));
  const file = source(dir.path);
  const input = {file, baseDir: dir.path, start: 0.02, end: 0.2};
  const result = await frames(input);
  assert.deepEqual(result.images.map(i => i.time), [0.04, 0.16]);
  const stepped = await frames({...input, start: 0.08, step: 0.04});
  assert.deepEqual(stepped.mappings.map(m => [m.requested, m.time]), [[0.08, 0.04], [0.12, 0.04], [0.16, 0.16]]);
  const movie = await clip(input);
  assert.equal(movie.sourceAtZero, 0.04);
  const {video, audio} = packetTimes(movie.file);
  assert.deepEqual(video.map(ms => ms - video[0]), [0, 120]);
  assert.equal(audio[0] - video[0], 80);
});

test("25 fps AVI 的 10–50 ms 非对齐窗口：首声 10 ms，取帧和切片都只含 40 ms 帧", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "video-kit-"));
  const file = join(dir.path, "short.avi");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=16x16:r=25:d=0.12",
    "-f", "lavfi", "-i", "sine=r=8000:d=0.12", "-c:v", "ffv1", "-c:a", "pcm_s16le", file]);
  const input = {file, baseDir: dir.path, start: 0.01, end: 0.05};
  assert.deepEqual((await frames(input)).images.map(i => i.time), [0.04]);
  const movie = await clip(input);
  assert.deepEqual([movie.firstVideoTime, movie.firstAudioTime, movie.sourceAtZero], [0.04, 0.01, 0.01]);
  const {video, audio} = packetTimes(movie.file);
  assert.deepEqual(video, [30]);
  assert.equal(audio[0], 0);
});

test("越界帧号和只有声音的原片分别指出原因", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "video-kit-"));
  const file = source(dir.path);
  const audio = join(dir.path, "audio.wav");
  execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vn", audio]);
  const request = {file, baseDir: dir.path, indices: [0]};
  await assert.rejects(frames({...request, indices: [0, 4]}), /indices.*4/);
  await assert.rejects(frames({...request, file: audio}), /视频轨|视频流/);
});
