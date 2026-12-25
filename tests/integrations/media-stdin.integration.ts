// node tests/integrations/media-stdin.integration.ts；图片取色使用 Image Kit 的本地依赖。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { object } from "../../plugins/contracts/model.ts";

const root = join(import.meta.dirname, "../..");
const kit = join(root, "plugins/extensions/image-kit");

await test("同一份取色请求：CLI 的 - 相对调用目录，文件相对文档目录", () => {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr caller-"));
  const cwd = lab.path;
  const sub = join(cwd, "jobs");
  const media = join(sub, "media");
  mkdirSync(media, { recursive: true });
  writeFileSync(join(cwd, "jr.yaml"), JSON.stringify({
    plugins: { lib: join(kit, "jr.yaml") }, exports: { cli: { inspect: "lib#cli/image" } },
  }));
  const doc = "images: [样本.ppm]\npoints: [[0, 0]]\n";
  writeFileSync(join(sub, "job.yaml"), doc);
  writeFileSync(join(sub, "job.json"), JSON.stringify({ baseDir: "media", images: ["样本.ppm"], points: [[0, 0]] }));
  for (const [dir, rgb] of [[cwd, [255, 0, 0]], [sub, [0, 0, 255]], [media, [0, 255, 0]]] as const) {
    writeFileSync(join(dir, "样本.ppm"), Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from(rgb)]));
  }
  for (const [path, rgba] of [
    ["-", [255, 0, 0, 255]], ["jobs/job.yaml", [0, 0, 255, 255]], ["jobs/job.json", [0, 255, 0, 255]],
  ] as const) {
    const result = spawnSync(process.execPath, [sourceLauncher, "inspect", "measure", path], {
      cwd, input: path === "-" ? doc : "", encoding: "utf8", windowsHide: true, timeout: 15_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, IMAGE_KIT_PYTHON: process.env.IMAGE_KIT_PYTHON,
        JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "jr", HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd,
      },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    const data: unknown = JSON.parse(result.stdout);
    assert(object(data) && Array.isArray(data.items) && data.items.length === 1 && object(data.items[0]));
    const { points } = data.items[0];
    assert(Array.isArray(points) && points.length === 1 && object(points[0]));
    assert.deepEqual(points[0].rgba, rgba);
  }
});
