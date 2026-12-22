import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { openIndex } from "../plugins/object-store/index/confirm.ts";
import { objects } from "../plugins/object-store/objects.ts";
import { localPaths } from "../plugins/object-store/local.ts";
import { destination, storageProfile } from "../plugins/object-store/settings.ts";

const binding = {
  OBJECT_STORE_ACCOUNT: "a".repeat(32), OBJECT_STORE_BUCKET: "fixture", OBJECT_STORE_PREFIX: "files",
  OBJECT_STORE_SCOPE: "one", OBJECT_STORE_INDEX: import.meta.filename + ".absent",
};
const jpeg = Buffer.from("ffd8ffe000104a4649460001ffd9", "hex");
const expires = () => Date.now() + 86_400_000;

test("JR 构建产物处理混合清单并复用同域确认，拒绝越界、换件和无凭据出链", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-bundles-"));
  t.after(() => dir.remove());
  const src = join(import.meta.dirname, "../plugins/object-store");
  const dest = join(dir.path, "dist");
  const launcher = join(import.meta.dirname, "../src/cli.ts");
  const home = join(dir.path, "home");
  const base = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: "--no-global-search-paths",
    HOME: dir.path, USERPROFILE: dir.path, TEMP: dir.path, TMP: dir.path, TMPDIR: dir.path, JR_HOME: home,
  };
  await promisify(execFile)(process.execPath, [launcher, "build", dest], {
    cwd: src, windowsHide: true, signal: t.signal,
    env: { ...base, JR_INVOKED_AS: "global-jr" },
  });
  const file = join(dir.path, "shared.sqlite");
  const opts = { ...binding, OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_CREDENTIAL: "", OBJECT_STORE_INDEX: file };
  const invoke = async (stdin: string | undefined, ...args: string[]) => {
    const env = args[0] === "put" ? { ...opts, OBJECT_STORE_ROOT: join(dir.path, "unused"), OBJECT_STORE_SCOPE: "unused" } : opts;
    const result = promisify(execFile)(process.execPath, [join(dest, "object.mjs"), ...args], {
      cwd: dir.path, windowsHide: true, signal: t.signal,
      env: { ...base, ...env }, timeout: 15_000,
    });
    if (stdin !== undefined) result.child.stdin!.end(stdin);
    const output: unknown = JSON.parse((await result).stdout);
    return output;
  };
  const run = (...args: string[]) => invoke(undefined, ...args);
  const list = join(dir.path, "refs.json");
  const data = [jpeg, Buffer.from("a,b\n"), jpeg];
  const files = data.map((bytes, i) => ({
    path: "样本 " + i + ".bin", sha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  files[2].sha256 = files[2].sha256.toUpperCase();
  const paths = files.map(item => join(dir.path, item.path));
  await Promise.all(paths.map((path, i) => writeFile(path, data[i])));
  await writeFile(list, JSON.stringify({ files }));
  const stats = { files: 3, distinct: 2, bytes: jpeg.length + 4 };
  assert.deepEqual(await run("check", list), stats);
  const yaml = "files:\n" + files.map(({ path, sha256 }) => "  - path: " + path + "\n    sha256: " + sha256).join("\n");
  assert.deepEqual(await invoke(yaml, "check", "-"), stats);
  await assert.rejects(invoke("files: [sensitive-sample", "check", "-"), (error: unknown) => {
    assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
    assert.equal(error.stdout, "");
    assert.match(String(error.stderr), /清单/);
    assert.doesNotMatch(String(error.stderr), /sensitive-sample/);
    return true;
  });
  await writeFile(join(dir.path, "too-large.yaml"), " ".repeat(512 * 1024) + yaml);
  await assert.rejects(run("check", "too-large.yaml"), /清单/);
  const target = destination(opts);
  const proof = { confirm: async () => expires() };
  // 既有索引中缺少媒体类型的旧键不能证明当前对象可用。
  const legacy = openIndex(file, target.scope);
  try {
    for (const [i, item] of files.entries()) {
      await legacy.ensure(item.sha256.toLowerCase() + ":" + data[i].length, proof.confirm);
    }
  } finally {
    legacy.close();
  }
  await assert.rejects(run("prepare", list), /凭据/);
  await objects(paths).prepare(proof, t.signal, target);
  const keys = files.map(item => target.prefix + "/" + target.scope + "/" + item.sha256.toLowerCase());
  const refs = files.map((item, i) => ({
    key: keys[i], sha256: item.sha256.toLowerCase(), size: data[i].length,
    mediaType: i === 1 ? "application/octet-stream" : "image/jpeg",
  }));
  const prepared = await run("prepare", "refs.json");
  assert.deepEqual(prepared, { ...stats, localHits: 2, confirmed: 0, keys, objects: refs });
  const profiles = join(dir.path, ".config", "jr-object-store");
  await mkdir(profiles, { recursive: true });
  const profile = { ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_CREDENTIAL: "fixture" };
  await writeFile(join(profiles, "default.json"), JSON.stringify(profile));
  const json = "示例.json";
  await writeFile(join(dir.path, json), data[1]);
  assert.deepEqual(await run("put", files[0].path, json, files[2].path), prepared);
  await assert.rejects(run("put", "--profile", "missing", json), /存储配置/);
  await assert.rejects(run("put", json, "../outside"), /预检/);
  // 指定根目录下的同名原件内容不同；两份内容均已在本机确认。
  const nested = join(dir.path, "nested");
  await mkdir(nested);
  await writeFile(join(nested, json), jpeg);
  await writeFile(join(profiles, "named.json"), JSON.stringify({ ...profile, OBJECT_STORE_ROOT: nested }));
  assert.deepEqual(await run("put", "--profile", "named", json), {
    files: 1, distinct: 1, bytes: jpeg.length, localHits: 1, confirmed: 0, keys: [keys[0]], objects: [refs[0]],
  });
  const receipt = join(dir.path, "receipt.json");
  await writeFile(receipt, JSON.stringify(prepared));
  await assert.rejects(run("url", receipt), /凭据/);
  await assert.rejects(run("url", list), (error: unknown) => {
    assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
    assert.equal(error.stdout, "");
    assert.match(String(error.stderr), /凭据/);
    assert.doesNotMatch(String(error.stderr), /样本|[a-f0-9]{64}/i);
    return true;
  });
  await writeFile(paths[1], jpeg);
  await assert.rejects(run("prepare", list), /SHA-256/);
  await writeFile(list, JSON.stringify({ files: [{ ...files[0], path: paths[0] }] }));
  await assert.rejects(run("check", list), /相对文件路径/);
});

test("配置名只能选择本机条目，原件只能使用根目录内的相对路径", () => {
  for (const name of ["../default", "", "a".repeat(65)]) assert.throws(() => storageProfile(name), /配置名/);
  for (const path of [import.meta.filename, "../outside", "C:outside", ".", "a\0b"]) {
    assert.throws(() => localPaths([path], import.meta.dirname), /相对文件路径/);
  }
});
