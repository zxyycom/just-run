// node --test tests/integrations/media-settings.integration.ts；需要 Image Kit 的 Python、Pillow、PyYAML。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { object } from "../../plugins/contracts/model.ts";
import { pythonBinding } from "../../plugins/native-process/index.ts";
import { openActions } from "../../plugins/runtime/actions.ts";

const kit = join(import.meta.dirname, "../../plugins/extensions/image-kit");

test("动作文件由 Python 展开一次，缺省时补取质量，first 限于本次调用", { timeout: 20_000 }, async () => {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr-media-files-"));
  const root = realpathSync(lab.path);
  const jrHome = join(root, "jr"), home = join(root, "home"), jobs = join(root, "bound/jobs");
  const settings = join(jrHome, "settings/@just-run/image-kit/settings.jr");
  for (const dir of [home, jobs, settings]) mkdirSync(dir, { recursive: true });
  Object.assign(process.env, { HOME: home, USERPROFILE: home, JR_HOME: jrHome });
  delete process.env.IMAGE_KIT_PYTHON;
  const file = join(jobs, "board.yaml");
  const config = join(settings, "defaults.yaml");
  const doc = "images: [sample.ppm]\noutput: {format: png}\n";
  writeFileSync(join(jobs, "sample.ppm"), Buffer.concat([Buffer.from("P6\n8 8\n255\n"), Buffer.alloc(192)]));
  writeFileSync(join(root, "jr.yaml"), JSON.stringify({ plugins: { image: join(kit, "jr.yaml") } }));
  writeFileSync(join(jrHome, "jr.yaml"), "exports: {actions: {both: ./policy.mjs#both}}\n");
  writeFileSync(join(jrHome, "policy.mjs"), `let n = 60;
export const both = () => ({ python: process.platform === "win32" ? "python" : "python3", quality: ++n });
`);
  writeFileSync(config, "provides: [quality]\nrun: {$unused: {}}\n");
  const { board } = await import(pathToFileURL(join(kit, "actions.mjs")).href);
  const session = pythonBinding(board, { version: "test", cwd: join(root, "bound") }).create();
  const jr = await openActions(join(root, "jr.yaml"));
  const input = { baseDir: "jobs", request: "board.yaml", presets: { print: { output: { quality: 77 } } } };
  const call = () => jr.call("image.board", { ...input, baseDir: jobs });
  async function quality(result: Promise<unknown>) {
    const value = await result;
    assert(object(value) && typeof value.receiptFile === "string");
    const receipt = JSON.parse(readFileSync(value.receiptFile, "utf8"));
    assert.equal(receipt.images[0].file, join(jobs, "sample.ppm"));
    return receipt.effective.output.quality;
  }
  try {
    // 超过 CLI 限长，且使用命令不接受的 YAML 锚点和合并键。
    writeFileSync(file, "#" + "x".repeat(1024 * 1024) + "\nimages: [sample.ppm]\noutput: {<<: &q {quality: 88}, format: png}\n");
    assert.equal(await quality(call()), 88);
    writeFileSync(file, doc + "preset: print\n");
    assert.equal(await quality(session.action(input)), 77);
    writeFileSync(file, doc + "preset: print\npresets: {print: {gap: 1}}\n");
    // 文件内同名预设整体替换外层；补取失败后不能把后项当作补充数据。
    await assert.rejects(session.action(input), /\$unused/);
    writeFileSync(config, "provides: [python, quality]\nload: first\nrun: {$both: {}}\n");
    assert.equal(await quality(call()), 61);
    assert.equal(await quality(call()), 62);
    assert.equal(await quality(session.action(input)), 63);
  } finally {
    await session.close();
    await jr.close();
  }
});
