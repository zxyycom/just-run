import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { object } from "../src/model.ts";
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

const launcher = join(import.meta.dirname, "../src/cli.ts");
function isolated(root: string) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: "--no-global-search-paths",
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, JR_HOME: join(root, "home"),
  };
}

test("Generate 的离线回执原样交给准备动作；移走内容后按引用复查", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-flow-"));
  const plugins = join(import.meta.dirname, "../plugins");
  const blobs = join(dir.path, "blobs");
  const env = {
    ...isolated(dir.path), ...binding, JR_INVOKED_AS: "global-jr",
    JR_GENERATE_PROVIDER: join(import.meta.dirname, "../examples/generate/offline.mjs"), JR_GENERATE_ROOT: blobs,
    OBJECT_STORE_BLOBS: blobs, OBJECT_STORE_INDEX: join(dir.path, "hits.sqlite"),
  };
  async function run(project: string, action: string, input: unknown): Promise<unknown> {
    const task = promisify(execFile)(process.execPath, [launcher, "run", "-"], {
      cwd: join(plugins, project), env, windowsHide: true, signal: t.signal, timeout: 30_000,
    });
    task.child.stdin!.end(JSON.stringify({ run: { ["$" + action]: input } }));
    const output: unknown = JSON.parse((await task).stdout);
    assert(Array.isArray(output) && output.length === 1 && object(output[0]));
    return output[0].result;
  }
  const generated = await run("generate", "generate", { profile: "demo", model: "echo", prompt: "hello" });
  const digest = createHash("sha256").update("hello").digest("hex");
  const source = join(blobs, digest);
  // 以隔离索引模拟已确认的同域对象，执行端没有任何存储凭据。
  await objects([source]).prepare({ confirm: async () => expires() }, t.signal, destination(env));
  const receipt = await run("object-store", "prepare", generated);
  assert.partialDeepStrictEqual(receipt, {
    files: 1, localHits: 1, confirmed: 0, objects: [{ sha256: digest, size: 5 }],
  });
  await unlink(source);
  assert.deepEqual(await run("object-store", "resolve", receipt), receipt);
});

test("JR 构建产物处理混合清单并复用同域确认，拒绝越界、换件和无凭据出链", async t => {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-bundles-"));
  t.after(() => dir.remove());
  const src = join(import.meta.dirname, "../plugins/object-store");
  const dest = join(dir.path, "dist");
  const base = isolated(dir.path);
  await promisify(execFile)(process.execPath, [launcher, "build", dest], {
    cwd: src, windowsHide: true, signal: t.signal,
    env: { ...base, JR_INVOKED_AS: "global-jr" },
  });
  const file = join(dir.path, "shared.sqlite");
  const opts = { ...binding, OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_CREDENTIAL: "", OBJECT_STORE_INDEX: file };
  const profiles = join(dir.path, ".config", "jr-object-store");
  await mkdir(profiles, { recursive: true });
  const profile = { ...binding, OBJECT_STORE_INDEX: file, OBJECT_STORE_CREDENTIAL: "fixture" };
  await writeFile(join(profiles, "default.json"), JSON.stringify(profile));
  const invoke = async (stdin: string | undefined, ...args: string[]) => {
    const env = args.includes("--env") ? opts : {
      ...opts, OBJECT_STORE_ROOT: join(dir.path, "unused"), OBJECT_STORE_SCOPE: "unused", OBJECT_STORE_BLOBS: dir.path,
    };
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
  assert.deepEqual(await invoke(yaml, "check", "-", "--env"), stats);
  await assert.rejects(run("--env", "check", list, "--profile", "default"), /互斥/);
  await assert.rejects(invoke("files: []\n" + yaml, "check", "-"), /清单/);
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
  await assert.rejects(run("prepare", "--env", list), /凭据/);
  await objects(paths).prepare(proof, t.signal, target);
  const keys = files.map(item => target.prefix + "/" + target.scope + "/" + item.sha256.toLowerCase());
  const refs = files.map((item, i) => ({
    key: keys[i], sha256: item.sha256.toLowerCase(), size: data[i].length,
    mediaType: i === 1 ? "application/octet-stream" : "image/jpeg",
  }));
  const prepared = await run("prepare", "refs.json");
  assert.deepEqual(prepared, { ...stats, localHits: 2, confirmed: 0, keys, objects: refs });
  const json = "示例.json";
  await writeFile(join(dir.path, json), data[1]);
  assert.deepEqual(await run("put", files[0].path, json, files[2].path), prepared);
  await assert.rejects(run("put", "--profile", "missing", json), /存储配置/);
  await assert.rejects(run("put", json, "../outside"), /第 2 .*相对文件路径/);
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
  await assert.rejects(invoke(JSON.stringify({ files: [{ ...content, size: 1 }] }), "prepare", "-", "--profile", "named"), /第 1 .*size/);
  await writeFile(blob, "x,y\n");
  await assert.rejects(invoke(mixed, "prepare", "-", "--profile", "named"), /第 2 .*SHA-256/);
  const receipt = join(dir.path, "receipt.json");
  await writeFile(receipt, JSON.stringify(prepared));
  assert.deepEqual(await run("resolve", receipt, "--profile", "named"), prepared);
  await assert.rejects(run("url", "--env", receipt), /凭据/);
  await assert.rejects(run("url", list), (error: unknown) => {
    assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
    assert.equal(error.stdout, "");
    assert.match(String(error.stderr), /仅接受对象引用/);
    assert.doesNotMatch(String(error.stderr), /样本|[a-f0-9]{64}/i);
    return true;
  });
  await writeFile(paths[1], jpeg);
  await assert.rejects(run("prepare", list), /第 2 .*SHA-256/);
  await writeFile(list, JSON.stringify({ files: [{ ...files[0], path: paths[0] }] }));
  await assert.rejects(run("check", list), /相对文件路径/);
});

test("配置名只能选择本机条目，原件只能使用根目录内的相对路径", () => {
  for (const name of ["../default", "", "a".repeat(65)]) assert.throws(() => storageProfile(name), /配置名/);
  for (const path of [import.meta.filename, "../outside", "C:outside", ".", "a\0b"]) {
    assert.throws(() => localPaths([path], import.meta.dirname), /相对文件路径/);
  }
});
