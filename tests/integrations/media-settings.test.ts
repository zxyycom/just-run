import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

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

test("四个随包 Python 适配器与源一致", () => {
  const canonical = readFileSync(join(root, "plugins/native-process/python.mjs"));
  for (const kit of ["image-kit", "video-kit", "audio-kit", "plot-kit"]) {
    assert(readFileSync(join(root, "plugins", "extensions", kit, "python.mjs")).equals(canonical), kit);
  }
});

test("Pick Board 启动和批注转换分别取端口和解释器，普通读回不读设置", () => run("pickBoard"));
