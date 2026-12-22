import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { promisify } from "node:util";
import { createBlobs } from "../src/blobs.ts";
import { object } from "../src/model.ts";
import { prepareObjects } from "../plugins/object-store/objects.ts";
import { localBatch, localPaths } from "../plugins/object-store/originals.ts";
import { destination, storageProfile } from "../plugins/object-store/settings.ts";

const binding = {
  OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files",
  OBJECT_STORE_SCOPE: "one", OBJECT_STORE_INDEX: import.meta.filename + ".absent",
};
const jpeg = Buffer.from("ffd8ffe000104a4649460001ffd9", "hex");
const expires = () => Date.now() + 86_400_000;

const launcher = join(import.meta.dirname, "../src/cli.ts");
const plugin = join(import.meta.dirname, "../plugins/object-store");
function isolated(root: string) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: "--no-global-search-paths",
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, JR_HOME: join(root, "home"),
  };
}

test("JR 托管内容引用交给准备动作；移走内容后按对象回执复查", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-flow-"));
  const blobs = join(dir.path, "blobs");
  const env = {
    ...isolated(dir.path), ...binding, JR_INVOKED_AS: "global-jr",
    OBJECT_STORE_BLOBS: blobs, OBJECT_STORE_INDEX: join(dir.path, "hits.sqlite"),
  };
  async function run(action: "prepare" | "resolve", input: unknown): Promise<unknown> {
    const task = promisify(execFile)(process.execPath, [launcher, "run", "-"], {
      cwd: plugin, env, windowsHide: true, signal: t.signal, timeout: 30_000,
    });
    task.child.stdin!.end(JSON.stringify({ run: { ["$" + action]: input } }));
    const output: unknown = JSON.parse((await task).stdout);
    assert(Array.isArray(output) && output.length === 1 && object(output[0]));
    return output[0].result;
  }
  const bytes = Buffer.from("hello");
  const digest = hash("sha256", bytes);
  const ref = await createBlobs(blobs).put(digest, Readable.from([bytes]));
  // 以隔离索引模拟已确认的同域对象，执行端没有任何存储凭据。
  await prepareObjects(localPaths([digest], blobs)).prepare({ confirm: async () => expires() }, t.signal, destination(env));
  const receipt = await run("prepare", { files: [ref] });
  assert.partialDeepStrictEqual(receipt, {
    files: 1, localHits: 1, confirmed: 0, objects: [{ sha256: digest, size: bytes.length }],
  });
  await unlink(join(blobs, digest));
  assert.deepEqual(await run("resolve", receipt), receipt);
});

test("在同一份 JR 构建产物上核对命令交付", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-bundles-"));
  const dest = join(dir.path, "dist");
  const base = isolated(dir.path);
  await promisify(execFile)(process.execPath, [launcher, "build", dest], {
    cwd: plugin, windowsHide: true, signal: t.signal, timeout: 30_000,
    env: { ...base, JR_INVOKED_AS: "global-jr" },
  });
  const file = join(dir.path, "shared.sqlite");
  const indexDir = join(dir.path, "index");
  // 让三种配置选择实际不同的目录。测试环境不随命令行参数切换。
  const env = {
    ...base, ...binding, OBJECT_STORE_ROOT: dest, OBJECT_STORE_BLOBS: dir.path,
    OBJECT_STORE_INDEX: join(indexDir, "env.sqlite"),
  };
  const profiles = join(dir.path, ".config", "jr-object-store");
  await mkdir(profiles, { recursive: true });
  const profile = { ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_CREDENTIAL: "fixture" };
  await writeFile(join(profiles, "default.json"), JSON.stringify(profile));
  const invoke = async (stdin: string | undefined, ...args: string[]) => {
    const result = promisify(execFile)(process.execPath, [join(dest, "object.mjs"), ...args], {
      cwd: dir.path, windowsHide: true, signal: t.signal,
      env, timeout: 15_000,
    });
    if (stdin !== undefined) result.child.stdin!.end(stdin);
    const output: unknown = JSON.parse((await result).stdout);
    return output;
  };
  const run = (...args: string[]) => invoke(undefined, ...args);
  const list = join(dir.path, "refs.json");
  const data = [jpeg, Buffer.from("a,b\n"), jpeg];
  const files = data.map((bytes, i) => ({
    path: "样本 " + i + ".bin", sha256: hash("sha256", bytes),
  }));
  files[2].sha256 = files[2].sha256.toUpperCase();
  const paths = files.map(item => join(dir.path, item.path));
  await Promise.all(paths.map((path, i) => writeFile(path, data[i])));
  await writeFile(list, JSON.stringify({ files }));
  const stats = { files: 3, distinct: 2, bytes: jpeg.length + 4 };
  await t.test("默认配置与显式环境独立；随包样例可用，清单解析失败无原文", async () => {
    assert.deepEqual(await run("check", list), stats);
    const sample = join(dest, "files.yaml");
    assert.deepEqual(await run("check", "--env", sample), { files: 1, distinct: 1, bytes: 5 });
    await assert.rejects(run("--env", "check", list, "--profile", "default"), /互斥/);
    const repeated = "files: " + JSON.stringify(files);
    await assert.rejects(invoke(repeated + "\n" + repeated, "check", "-"), /清单/);
    await assert.rejects(invoke("files: [sensitive-sample", "check", "-"), (error: unknown) => {
      assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
      assert.equal(error.stdout, "");
      assert.match(String(error.stderr), /清单/);
      assert.doesNotMatch(String(error.stderr), /sensitive-sample/);
      return true;
    });
    await writeFile(join(dir.path, "too-large.yaml"), " ".repeat(512 * 1024) + JSON.stringify({ files }));
    await assert.rejects(run("check", "too-large.yaml"), /清单/);
    // 同一份有效清单和无凭据环境，补齐索引父目录后才应报凭据错误。
    await assert.rejects(run("prepare", "--env", sample), { stdout: "", stderr: /OBJECT_STORE_INDEX/ });
    await mkdir(indexDir);
    await assert.rejects(run("prepare", "--env", sample), { stdout: "", stderr: /凭据/ });
  });

  const target = destination(profile);
  const batch = localPaths(files.map(item => item.path), dir.path);
  await prepareObjects(batch).prepare({ confirm: async () => expires() }, t.signal, target);
  const keys = files.map(item => target.prefix + "/" + target.scope + "/" + item.sha256.toLowerCase());
  const refs = files.map((item, i) => ({
    key: keys[i], sha256: item.sha256.toLowerCase(), size: data[i].length,
    mediaType: i === 1 ? "application/octet-stream" : "image/jpeg",
  }));
  const prepared = { ...stats, localHits: 2, confirmed: 0, keys, objects: refs };
  const json = "示例.json";
  await writeFile(join(dir.path, json), data[1]);

  await t.test("路径和清单返回同一有序回执；指定版本换件后不能复用确认", async () => {
    assert.deepEqual(await run("prepare", "refs.json"), prepared);
    assert.deepEqual(await run("put", files[0].path, json, files[2].path), prepared);
    await assert.rejects(run("put", "--profile", "missing", json), /存储配置/);
    await assert.rejects(run("put", json, "../outside"), /第 2 .*相对文件路径/);
    await writeFile(paths[1], jpeg);
    await assert.rejects(run("prepare", list), /第 2 .*SHA-256/);
  });

  await t.test("具名配置按受信根目录读取混合来源；默认配置不继承内容目录", async () => {
    // 指定根目录下的同名原件内容不同；两份内容均已在本机确认。
    const nested = join(dir.path, "nested");
    await mkdir(nested);
    await writeFile(join(nested, json), jpeg);
    await writeFile(join(profiles, "named.json"), JSON.stringify({
      ...profile, OBJECT_STORE_ROOT: nested, OBJECT_STORE_BLOBS: dir.path,
    }));
    assert.deepEqual(await run("put", "--profile", "named", json), {
      files: 1, distinct: 1, bytes: jpeg.length, localHits: 1, confirmed: 0, keys: [keys[0]], objects: [refs[0]],
    });
    const content = { sha256: files[1].sha256, size: data[1].length };
    const mixed = JSON.stringify({ files: [{ ...files[0], path: json }, content, { ...files[0], path: json }] });
    const blob = join(dir.path, content.sha256);
    await writeFile(blob, data[1]);
    await assert.rejects(invoke(JSON.stringify({ files: [content] }), "check", "-"), /BLOBS/);
    assert.deepEqual(await invoke(mixed, "--profile", "named", "check", "-"), stats);
    assert.deepEqual(await invoke(mixed, "prepare", "-", "--profile", "named"), prepared);
  });

  await t.test("用回执复查；缺少凭据或错传原件清单时不输出链接", async () => {
    const receipt = join(dir.path, "receipt.json");
    await writeFile(receipt, JSON.stringify(prepared));
    assert.deepEqual(await run("resolve", receipt), prepared);
    for (const { args, reason } of [
      { args: ["--env", receipt], reason: /凭据/ },
      { args: [list], reason: /仅接受对象引用/ },
    ]) {
      await assert.rejects(run("url", ...args), (error: unknown) => {
        assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
        assert.equal(error.stdout, "");
        assert.match(String(error.stderr), reason);
        assert.doesNotMatch(String(error.stderr), /样本|[a-f0-9]{64}/i);
        return true;
      });
    }
  });
});

test("内容目录以摘要定位，仍逐项核对实际字节和声称的长度", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-blob-"));
  const sha256 = hash("sha256", jpeg);
  const file = join(dir.path, sha256);
  const ref = { sha256, size: jpeg.length };
  const check = (files: unknown[]) => localBatch({ files }, { OBJECT_STORE_BLOBS: dir.path });
  await writeFile(file, jpeg);
  assert.throws(() => check([ref, { ...ref, size: ref.size + 1 }]), /第 2 .*size/);
  assert.throws(() => check([{ ...ref, path: "a" }]), /第 1 .*path/);
  await writeFile(file, Buffer.alloc(ref.size));
  assert.throws(() => check([ref]), /第 1 .*SHA-256/);
});

test("配置名只能选择本机条目，原件只能使用根目录内的相对路径", () => {
  assert.throws(() => destination({ ...binding, OBJECT_STORE_ACCOUNT: "bad" }), /ACCOUNT/);
  if (process.platform === "win32") assert.throws(() => destination({ ...binding, OBJECT_STORE_INDEX: "/db" }), /INDEX/);
  for (const name of ["../default", "", "a".repeat(65)]) assert.throws(() => storageProfile(name), /配置名/);
  for (const path of [import.meta.filename, "../outside", "C:outside", ".", "a\0b"]) {
    assert.throws(() => localPaths([path], import.meta.dirname), /相对文件路径/);
  }
});
