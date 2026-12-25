import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checksums } from "../../plugins/build/release.ts";

test("清单只覆盖点名附件，按稳定顺序输出；复验拒绝缺项和同名换件", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-sums-"));
  const dir = lab.path;
  await writeFile(join(dir, "notes 1.mjs"), "abc");
  await writeFile(join(dir, "a.zip"), "");
  await writeFile(join(dir, "local.txt"), "local");
  const files = ["notes 1.mjs", "a.zip"];
  const { path } = await checksums({ dir, files });
  const expected = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  a.zip\n"
    + "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  notes 1.mjs\n";
  assert.equal(await readFile(path, "utf8"), expected);
  await checksums({ dir, files: files.toReversed(), verify: true });
  await assert.rejects(checksums({ dir, files: ["a.zip"], verify: true }), /清单或摘要不符/);
  await writeFile(join(dir, "notes 1.mjs"), "abd");
  await assert.rejects(checksums({ dir, files, verify: true }), /清单或摘要不符/);
  await assert.rejects(checksums({ dir, files }), { code: "EEXIST" });
  assert.equal(await readFile(path, "utf8"), expected);
});

test("在写入前拒绝越界、同名或缺失附件", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-sums-"));
  const dir = lab.path;
  await writeFile(join(dir, "a"), "a");
  await assert.rejects(checksums({ dir, files: ["../a"] }), /同一目录/);
  await assert.rejects(checksums({ dir, files: ["a", "A"] }), /重复/);
  await assert.rejects(checksums({ dir, files: ["SHA256SUMS.txt"] }), /重复/);
  await assert.rejects(checksums({ dir, files: ["a", "missing"] }), /缺少附件/);
  await assert.rejects(readFile(join(dir, "SHA256SUMS.txt")), { code: "ENOENT" });
});
