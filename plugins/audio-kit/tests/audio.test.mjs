import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { tracks, measure, clip } from "../actions.mjs";

const read = file => JSON.parse(readFileSync(file, "utf8"));

function source(dir) {
  // 第 0 轨正常；第 1 轨晚 0.5 s，左声道静音 1.94–2.08 s，右声道持续。
  const tone = "0.5*cos(2*PI*500*n/8000)";
  const file = "双轨.mka";
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "aevalsrc=" + tone + "|0.125:s=8000:d=3",
    "-itsoffset", "0.5", "-f", "lavfi", "-i",
    "aevalsrc='if(between(n,11520,12639),0," + tone + ")|0.25':s=8000:d=2.5",
    "-map", "0:a", "-map", "1:a", "-c:a", "pcm_s16le", "-output_ts_offset", "4", join(dir, file)]);
  return {file, baseDir: dir, track: 1, start: 1.9, end: 2.3};
}

test("指定轨的单侧断声、同窗正常对照及选声道 WAV", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "audio-kit-"));
  const input = source(dir.path);
  const info = await tracks({baseDir: input.baseDir, file: input.file});
  assert.deepEqual(info.tracks.map(t => [t.track, t.trackStart, t.channelCount]), [[0, 0, 2], [1, 0.5, 2]]);
  const result = await measure(input);
  const [left, right] = result.channels;
  assert.deepEqual([left.channel, right.channel, right.peak, right.rms], [0, 1, 0.25, 0.25]);
  assert.deepEqual(left.silences, [{start: 1.94, end: 2.08, duration: 0.14}]);
  assert.ok(Math.abs(left.peakDbFS + 6.0206) < 0.001);
  assert.equal(result.sync.deltaMs, null);
  assert.deepEqual(result.sync.missing, ["contactTime"]);
  assert.deepEqual(right.silences, []);
  assert.deepEqual(right.onsets, []); // 窗口起点并非起音
  const normal = await measure({...input, track: 0, channel: 1, contactTime: 2, hopMs: 10});
  assert.deepEqual(normal.channels.map(c => [c.channel, c.rms, c.silences]), [[1, 0.125, []]]);
  assert.deepEqual(normal.sync.missing, ["onsetTime"]);
  assert.equal(normal.sync.deltaMs, null);
  const [steady] = normal.channels;
  assert.equal(steady.levels, undefined);
  const levels = read(steady.levelsFile);
  assert.equal(levels.length, 40);
  assert.deepEqual([levels[0].time, levels.at(-1).time, levels.at(-1).end], [1.9, 2.29, 2.3]);
  const wav = await clip({...input, channel: 0, outDir: "回听"});
  const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", wav.file, "-f", "s16le", "pipe:1"]);
  assert.equal(pcm.length, 3200 * 2);
  assert.equal(pcm.readInt16LE(1439 * 2), 0);
  assert.equal(pcm.readInt16LE(1440 * 2), 16384);
  await assert.rejects(clip({...input, outDir: "回听"}), /outDir.*已存在/);
});

test("错开窗口仍定位 +80 ms，样点和频谱复用同一时间轴", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "audio-kit-"));
  const input = {...source(dir.path), channel: 0};
  const a = await measure({...input, contact: {source: input.file, images: [{time: 2}]}});
  const b = await measure({...input, start: 2.001, end: 2.2, contactTime: 2,
    waveform: true, spectrum: true, bands: [[400, 600]]});
  assert.deepEqual([a.origin, a.trackStart, a.sampleRate], [4, 0.5, 8000]);
  assert.deepEqual([a.sync.onsetTime, a.sync.deltaMs, b.sync.onsetTime, b.sync.deltaMs], [2.08, 80, 2.08, 80]);
  const [ch] = b.channels;
  assert.deepEqual(read(ch.waveformFile)[632], {time: 2.08, value: 0.5});
  const spectrum = read(ch.spectrumFile);
  assert.equal(spectrum.x.length, 8); // 199 ms 内有 8 个完整的 40 ms 窗，不给尾段补零。
  assert.deepEqual([spectrum.x[5], spectrum.y[20]], [2.101, 500]);
  assert.deepEqual([spectrum.xUnit, spectrum.yUnit, spectrum.unit], ["s", "Hz", "FS"]);
  assert.ok(Math.abs(spectrum.values[20][5] - 0.5) < 0.0001);
  assert.ok(Math.abs(ch.levels[5].bandPower[0] - 0.125) < 0.0001);
});

test("无音轨时明确缺项，不能构造零时差", async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "audio-kit-"));
  const file = join(dir.path, "silent.mkv");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=16x16:d=0.1", "-c:v", "ffv1", file]);
  const {channels, sync} = await measure({file, contactTime: 0, baseDir: dir.path});
  assert.deepEqual(channels, []);
  assert.deepEqual(sync.missing, ["track"]);
  assert.equal(sync.deltaMs, null);
});
