import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, open, readFile, readdir, symlink, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { checkBatch, FileInputError } from "../../plugins/extensions/object-store/originals.ts";
import { localPaths } from "../../plugins/extensions/object-store/snapshots.ts";

const mib = 1024 * 1024;
const digest = (bytes: Buffer) => hash("sha256", bytes);

function setTemp(t: TestContext, path: string) {
  for (const key of ["TMPDIR", "TMP", "TEMP"]) {
    const before = process.env[key];
    process.env[key] = path;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
  assert.equal(tmpdir(), path);
}

async function preparePaths(...args: Parameters<typeof localPaths>) {
  await using batch = await localPaths(...args);
}

test("批内小件共享内存预算，溢出快照保留跨块尾部和核验版本", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-snapshot-test-"));
  const root = dir.path;
  const temp = join(root, "temp");
  await mkdir(temp);
  setTemp(t, temp);
  const small = Buffer.alloc(4 * mib, 1);
  const large = Buffer.alloc(4 * mib + 6, 2);
  Buffer.from("89504e470d0a1a0a", "hex").copy(large);
  large.write("IHDR", 12);
  // IEND 横跨最后两次读取；文件仍小于单个内存预算。
  large.write("IEND", large.length - 8);
  await writeFile(join(root, "a"), small);
  await writeFile(join(root, "b"), large);
  await writeFile(join(root, "c"), large);
  // 允许暂存不同路径上的重复件，观察它是否在移交批次前释放。
  const limits = { maxBytes: large.length, maxFiles: 4, maxBatchBytes: small.length + 2 * large.length };
  {
    await using batch = await localPaths(["a", "b", "c", "b"], root, undefined, limits);
    const a = digest(small);
    const b = digest(large);
    assert.deepEqual(batch.summary, { files: 4, distinct: 2, bytes: small.length + large.length });
    assert.deepEqual(batch.order, [a, b, b, b]);
    const memory = batch.unique.get(a);
    const disk = batch.unique.get(b);
    assert.ok(memory && "bytes" in memory);
    assert.ok(disk && "file" in disk);
    assert.equal(disk.mediaType, "image/png");
    assert.equal((await readdir(temp, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).length, 1);
    await writeFile(join(root, "a"), Buffer.from("changed"));
    await writeFile(join(root, "b"), Buffer.from("changed"));
    assert.equal(digest(memory.bytes), a);
    assert.equal(digest(await readFile(disk.file)), b);
  }
  assert.deepEqual(await readdir(temp), []);
  large.write("X", large.length - 8);
  await writeFile(join(root, "a"), small);
  await writeFile(join(root, "b"), large);
  const exact = { ...limits, maxBatchBytes: small.length + large.length };
  await assert.rejects(preparePaths(["a", "c", "missing"], root, undefined, exact),
    { constructor: FileInputError, message: /第 3 .*不可读/ });
  assert.deepEqual(await readdir(temp), []);
  await using invalidTail = await localPaths(["a", "b"], root, undefined, exact);
  assert.equal(invalidTail.unique.get(digest(large))?.mediaType, "application/octet-stream");
});

test("只核验和无法纳入限额的候选不依赖可写临时目录", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-snapshot-budget-"));
  const large = Buffer.alloc(8 * mib + 1);
  const file = "large";
  await writeFile(join(dir.path, file), large);
  setTemp(t, join(dir.path, "missing-temp"));
  const limits = { maxBytes: large.length, maxFiles: 2, maxBatchBytes: large.length - 1 };
  await assert.rejects(preparePaths([file], dir.path, undefined, limits), /maxBatchBytes/);
  await assert.rejects(preparePaths([file], dir.path, undefined, { ...limits, maxBatchBytes: large.length }),
    { constructor: FileInputError, message: /第 1 .*写入临时快照/ });
  const result = await checkBatch({ files: [{ path: file }] }, { OBJECT_STORE_ROOT: dir.path }, undefined,
    { ...limits, maxBatchBytes: large.length });
  assert.deepEqual(result, { files: 1, distinct: 1, bytes: large.length });
  assert.deepEqual(await readdir(dir.path), [file]);
});

test("拒绝指向根目录外的路径，不误拒根目录内的目录链接", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-snapshot-root-"));
  const root = join(dir.path, "root");
  const outside = join(dir.path, "root-sibling");
  const inside = join(root, "originals");
  await mkdir(inside, { recursive: true });
  await mkdir(outside);
  const sample = Buffer.from("original");
  await writeFile(join(inside, "a"), sample);
  await writeFile(join(outside, "a"), sample);
  await symlink(outside, join(root, "escape"), "junction");
  await symlink(inside, join(root, "alias"), "junction");
  await assert.rejects(preparePaths(["escape/a"], root), /根目录内的文件/);
  await using batch = await localPaths(["alias/a", "originals/a"], root);
  assert.deepEqual(batch.order, [digest(sample), digest(sample)]);
});

test("落盘快照会续写短写，失败时关闭并清理", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-snapshot-cancel-"));
  const temp = join(dir.path, "temp");
  await mkdir(temp);
  setTemp(t, temp);
  const file = join(dir.path, "large");
  const bytes = Buffer.alloc(8 * mib + 1, 2);
  bytes.fill(1, 0, 73);
  await writeFile(file, bytes);

  let prototype: FileHandle;
  {
    await using probe = await open(file, "r");
    prototype = Object.getPrototypeOf(probe);
  }
  const write: (buffer: Buffer, offset: number, length: number) => Promise<{ bytesWritten: number; buffer: Buffer }> = prototype.write;
  const id = digest(bytes);
  for (const scenario of ["取消", "磁盘写满", "短写后重试", "原件等长变更"] as const) {
    await t.test(scenario, async t => {
      const stop = new AbortController();
      const reason = Error("中途取消");
      let partial: { bytes: number; requested: number; handle: FileHandle } | undefined;
      let writesAfterCancel = 0;
      let diskFull = false;
      t.mock.method(prototype, "write", async function (this: FileHandle, buffer: Buffer, offset: number, length: number) {
        if (stop.signal.aborted) writesAfterCancel++;
        if (!partial) {
          const result = await write.call(this, buffer, offset, Math.min(length, 73));
          partial = { bytes: (await this.stat()).size, requested: length, handle: this };
          if (scenario === "取消") stop.abort(reason);
          if (scenario === "原件等长变更") {
            // 更改已读过的字节；摘要仍可能匹配旧内容，必须复核文件版本。
            await using edit = await open(file, "r+");
            await edit.writeFile(Buffer.of(0));
            await edit.utimes(1, 1);
          }
          return result;
        }
        if (scenario === "磁盘写满") {
          diskFull = true;
          throw Object.assign(Error("fixture write failed"), { code: "ENOSPC" });
        }
        return write.call(this, buffer, offset, length);
      });

      if (scenario === "短写后重试") {
        await using batch = await localPaths(["large"], dir.path);
        const item = batch.unique.get(id);
        assert.ok(item && "file" in item);
        assert.equal(digest(await readFile(item.file)), id);
      } else if (scenario === "取消") {
        await assert.rejects(preparePaths(["large"], dir.path, stop.signal), error => error === reason);
        assert.equal(writesAfterCancel, 0);
      } else if (scenario === "磁盘写满") {
        await assert.rejects(preparePaths(["large"], dir.path), { constructor: FileInputError, message: /第 1 .*写入临时快照/ });
        assert.ok(diskFull);
      } else {
        await assert.rejects(preparePaths(["large"], dir.path), { constructor: FileInputError, message: /第 1 .*核验期间发生变化/ });
      }
      assert.ok(partial && partial.bytes > 0 && partial.bytes < partial.requested);
      assert.equal(partial.handle.fd, -1);
      assert.deepEqual(await readdir(temp), []);
    });
  }
});
