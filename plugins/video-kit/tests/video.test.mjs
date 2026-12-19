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

test("变帧率按显示时点找帧，重复请求共用原帧，前后邻帧含末帧", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "video-kit-"));
  source(dir.path);
  const request = join(dir.path, "frames.yaml");
  writeFileSync(request, "file: 变帧 率.mkv\ntimes: [0.21, 0.12, 0.04]\nneighbors: 1\noutDir: 取帧");
  const {origin, images, mappings, intervals} = await frames({request});
  assert.equal(origin, 4);
  assert.deepEqual(images.map(i => i.time), [0, 0.04, 0.16, 0.2]);
  assert.deepEqual(intervals, [0.04, 0.12, 0.04]);
  assert.deepEqual(mappings.map(m => [m.requested, m.id]), [
    [0.21, images[3].id], [0.12, images[1].id], [0.04, images[1].id],
  ]);
  assert.ok(images.every(i => isAbsolute(i.file)));
  const last = readFileSync(images[3].file);
  const gray = execFileSync("ffmpeg", ["-v", "error", "-i", images[3].file,
    "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]);
  assert.ok(gray[0] > 165 && gray[0] < 200);
  await assert.rejects(frames({request}), /outDir.*已存在/);
  assert.deepEqual(readFileSync(images[3].file), last);
});

test("半开窗口不取终点，原速切片保留轨间偏移", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "video-kit-"));
  const file = source(dir.path);
  const input = {file, baseDir: dir.path, start: 0.02, end: 0.2};
  const result = await frames(input);
  assert.deepEqual(result.images.map(i => i.time), [0.04, 0.16]);
  const movie = await clip(input);
  assert.equal(movie.sourceAtZero, 0.04);
  const {streams} = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries",
    "stream=start_time", "-of", "json", movie.file]));
  assert.equal(Math.round((streams[1].start_time - streams[0].start_time) * 1000), 80);
});
