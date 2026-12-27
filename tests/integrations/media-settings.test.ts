import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { syncMediaPython } from "../../scripts/sync-media-python.ts";

const root = join(import.meta.dirname, "../..");
const fixture = join(import.meta.dirname, "media-settings-fixture.mjs");

function run(scenario: string) {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr-media-settings-"));
  const home = join(lab.path, "home"), jrHome = join(lab.path, "jr"), cwd = join(lab.path, "work");
  for (const dir of [home, jrHome, cwd]) mkdirSync(dir);
  execFileSync(process.execPath, [fixture, scenario, lab.path], {
    cwd, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      HOME: home, USERPROFILE: home, JR_HOME: jrHome, TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path },
    stdio: ["ignore", "pipe", "pipe"], timeout: 15_000,
  });
}

test("媒体动作共用 Python，专属覆盖与撤销、环境变量和目录隔离", () => run("sharedPython"));
test("媒体用受信全局动作选择 Python，仅缺省质量的拼版执行质量请求", () => run("requestedSettings"));
test("拼版单次传输的解释器与质量用同一份设置", () => run("boardSnapshot"));
test("复用会话装配不读 Settings，显式解释器跳过默认解析", () => run("reusedPython"));
test("复用会话只有队首选 Python，后续独立取质量，队首失败再补选", () => run("queuedSettings"));
test("复用补值拒绝过早的最终帧，按整个在途请求计量并释放字节", () => run("deferredQueue"));
test("单次入口拒绝补值完成前的结果和非法 UTF-8，不回写迟到的补值", () => run("standaloneFields"));
test("复用会话撤销选解释器的队首后继续交付，迟到结果不能覆盖已选路径", () => run("cancelledSelection"));

const source = "plugins/native-process/python.mjs";
const copies = ["audio-kit", "image-kit", "plot-kit", "video-kit"].map(kit => `plugins/extensions/${kit}/python.mjs`);

function checkAdapters(directory: string) {
  const canonical = readFileSync(join(directory, source));
  for (const path of copies) {
    assert(readFileSync(join(directory, path)).equals(canonical), path + " 与源不一致，请在仓库根运行 bun run sync:media-python");
  }
}

test("四个随包 Python 适配器与源一致", () => checkAdapters(root));

test("适配器同步先核对全部目标，只更新有差异的副本", async () => {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr-media-sync-"));
  const at = (path: string) => join(lab.path, path);
  for (const path of [source, ...copies]) mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(source), "// new\r\n");
  const existing = copies.slice(0, -1);
  for (const path of existing) writeFileSync(at(path), "// old");
  await assert.rejects(syncMediaPython(lab.path), /video-kit/);
  for (const path of existing) assert.equal(readFileSync(at(path), "utf8"), "// old");

  writeFileSync(at(copies[copies.length - 1]), "// old");
  await syncMediaPython(lab.path);
  assert.equal(readFileSync(at(source), "utf8"), "// new\r\n");
  checkAdapters(lab.path);

  for (const path of copies) utimesSync(at(path), 1, 1);
  const modified = () => copies.map(path => statSync(at(path)).mtimeMs);
  const before = modified();
  assert.deepEqual(await syncMediaPython(lab.path), []);
  assert.deepEqual(modified(), before);

  writeFileSync(at(copies[0]), "// old");
  assert.deepEqual(await syncMediaPython(lab.path), [copies[0]]);
  assert.deepEqual(modified().slice(1), before.slice(1));
  checkAdapters(lab.path);
});

test("Pick Board 启动和批注转换分别取端口和解释器，普通读回不读设置", () => run("pickBoard"));
