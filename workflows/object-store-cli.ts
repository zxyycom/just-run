import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { mkdir, mkdtempDisposable, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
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
// 即使上层吞掉异常，误发请求也会使动作或命令进程以非零状态退出。
const offline = "--import=data:text/javascript,globalThis.fetch=()=>process.exit(78)";

function isolated(root: string) {
  return {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: "--no-global-search-paths",
    HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, JR_HOME: join(root, "home"),
  };
}

test("JR 动作接受路径和托管内容引用；移走内容后按对象回执复查", async t => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-flow-"));
  const blobs = join(dir.path, "blobs");
  const env = {
    ...isolated(dir.path), ...binding, JR_INVOKED_AS: "global-jr",
    OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_BLOBS: blobs, OBJECT_STORE_INDEX: join(dir.path, "hits.sqlite"),
  };
  async function run(action: "check" | "prepare" | "resolve", input: unknown): Promise<unknown> {
    const task = promisify(execFile)(process.execPath, [offline, launcher, "run", "-"], {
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
  const source = join(dir.path, "example.txt");
  await writeFile(source, bytes);
  const input = { files: [{ path: "example.txt" }, ref] };
  const stats = { files: 2, distinct: 1, bytes: bytes.length };
  assert.deepEqual(await run("check", input), stats);
  // 以隔离索引模拟已确认的同域对象，执行端没有任何存储凭据。
  const target = destination(env);
  await prepareObjects(await localPaths([digest], blobs), { confirm: async () => expires() }, t.signal, target);
  const receipt = await run("prepare", input);
  const key = "files/" + target.scope + "/" + digest;
  const item = { key, sha256: digest, size: bytes.length, mediaType: "application/octet-stream" };
  assert.deepEqual(receipt, { ...stats, localHits: 1, confirmed: 0, keys: [key, key], objects: [item, item] });
  await unlink(source);
  await unlink(join(blobs, digest));
  assert.deepEqual(await run("resolve", receipt), receipt);
});

test("在同一份 JR 构建产物上核对命令与 Node 交付", async t => {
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
  const profile = { ...binding, OBJECT_STORE_INDEX: file };
  await writeFile(join(profiles, "default.json"), JSON.stringify(profile));
  const auth = { accessKeyId: randomUUID(), secretAccessKey: randomUUID() };
  const credentials = { OBJECT_STORE_ACCESS_KEY_ID: auth.accessKeyId, OBJECT_STORE_SECRET_ACCESS_KEY: auth.secretAccessKey };
  const execute = (args: string[], stdin?: string, supplied?: typeof credentials) => {
    const result = promisify(execFile)(process.execPath, [offline, join(dest, "object.mjs"), ...args], {
      cwd: dir.path, windowsHide: true, signal: t.signal,
      env: { ...env, ...supplied }, timeout: 15_000,
    });
    result.child.stdin!.end(stdin);
    return result;
  };
  const run = async (args: string[], stdin?: string): Promise<unknown> =>
    JSON.parse((await execute(args, stdin)).stdout);
  async function rejected(args: string[], reason: RegExp, stdin?: string, supplied?: typeof credentials) {
    await assert.rejects(execute(args, stdin, supplied), (error: unknown) => {
      assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
      assert.ok("code" in error && typeof error.code === "number" && error.code !== 0 && error.code !== 78);
      assert.ok(error.stdout === "");
      const message = String(error.stderr);
      assert.ok(!/sensitive-sample|样本|[a-f0-9]{64}|X-Amz-/i.test(message));
      assert.ok(Object.values(credentials).every(value => !message.includes(value)));
      assert.ok(reason.test(message), "未报告预期原因：" + reason);
      return true;
    });
  }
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
    assert.deepEqual(await run(["check", list]), stats);
    const sample = join(dest, "files.yaml");
    assert.deepEqual(await run(["check", "--env", sample]), { files: 1, distinct: 1, bytes: 5 });
    await rejected(["--env", "check", list, "--profile", "default"], /互斥/);
    const repeated = "files: " + JSON.stringify(files);
    await rejected(["check", "-"], /清单/, repeated + "\n" + repeated);
    await rejected(["check", "-"], /清单/, "files: [sensitive-sample");
    await writeFile(join(dir.path, "too-large.yaml"), " ".repeat(512 * 1024) + JSON.stringify({ files }));
    await rejected(["check", "too-large.yaml"], /清单/);
    // 同一份有效清单和无凭据环境，补齐索引父目录后才应报凭据错误。
    await rejected(["prepare", "--env", sample], /OBJECT_STORE_INDEX/);
    await mkdir(indexDir);
    await rejected(["prepare", "--env", sample], /凭据/);
  });

  const target = destination(profile);
  const batch = await localPaths(files.map(item => item.path), dir.path);
  await prepareObjects(batch, { confirm: async () => expires() }, t.signal, target);
  const keys = files.map(item => target.prefix + "/" + target.scope + "/" + item.sha256.toLowerCase());
  const refs = files.map((item, i) => ({
    key: keys[i], sha256: item.sha256.toLowerCase(), size: data[i].length,
    mediaType: i === 1 ? "application/octet-stream" : "image/jpeg",
  }));
  const prepared = { ...stats, localHits: 2, confirmed: 0, keys, objects: refs };
  const json = "示例.json";
  await writeFile(join(dir.path, json), data[1]);

  // 只断言字段判断结果，失败时也不打印链接、签名或凭据。
  function signed(value: string, key: string, { accessKeyId, secretAccessKey } = auth) {
    assert.ok(URL.canParse(value));
    const url = new URL(value);
    assert.ok(url.origin === target.endpoint && url.pathname === "/fixture/" + key);
    assert.ok(url.searchParams.get("X-Amz-Credential")?.startsWith(accessKeyId + "/"));
    assert.ok(url.searchParams.get("X-Amz-Signature") && !value.includes(secretAccessKey));
    return url.searchParams;
  }

  await t.test("独立 Node 客户端：条件写入后命中，移走原件仍可用单项回执出链", async t => {
    const requests: Request[] = [];
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const request = new Request(...args);
      requests.push(request);
      if (request.method === "HEAD") return new Response(null, { status: 404 });
      return new Response(null, { headers: {
        date: new Date().toUTCString(), "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '"',
      } });
    });
    // 在导入前隔离传输与执行端凭据，显式传入的另一对凭据不可与环境混用。
    t.mock.property(process, "env", credentials);
    const { createObjectStore }: typeof import("../plugins/object-store/access.ts") =
      await import(pathToFileURL(join(dest, "access.mjs")).href);
    const options = {
      account: binding.OBJECT_STORE_ACCOUNT, bucket: "fixture", prefix: "files", scope: "one",
      root: dir.path, index: join(dir.path, "node.sqlite"), accessKeyId: randomUUID(), secretAccessKey: randomUUID(),
    };
    const client = createObjectStore(options);
    const source = join(dir.path, "node.bin");
    await writeFile(source, jpeg);
    const shared = await client.share("node.bin");
    const receipt = await client.prepare({ path: "node.bin", sha256: files[0].sha256 });
    const text = JSON.stringify(receipt);
    assert.ok([options.accessKeyId, options.secretAccessKey, ...Object.values(credentials), "X-Amz-"]
      .every(mark => !text.includes(mark)));
    assert.partialDeepStrictEqual(receipt, { localHits: 1, confirmed: 0, objects: [refs[0]] });
    await unlink(source);
    const linked = await client.url(receipt);
    assert.deepEqual(requests.map(r => r.method), ["HEAD", "PUT"]);
    for (const value of [shared, linked]) {
      const params = signed(value, keys[0], options);
      assert.ok(params.get("X-Amz-Expires") === "900");
    }
    const [, put] = requests.map(r => signed(r.url, keys[0], options));
    const headers = put.get("X-Amz-SignedHeaders")?.split(";");
    assert.ok(headers?.includes("if-none-match") && headers.includes("content-type"));
    await assert.rejects(client.url(prepared), /单个/);
    await assert.rejects(async () => createObjectStore({ ...options, secretAccessKey: undefined }).url(receipt), /凭据/);
    const empty = createObjectStore({ ...options, index: join(dir.path, "empty.sqlite") });
    await assert.rejects(empty.url(receipt), /缺失/);
    assert.deepEqual(requests.map(r => r.method), ["HEAD", "PUT", "HEAD"]);
  });

  await t.test("一步交付路径或清单与分步出链均按序输出，重复内容复用同一链接", async () => {
    for (const { args, stdin } of [
      { args: ["share", files[0].path, json, files[2].path] },
      { args: ["share", "--manifest", "-"], stdin: JSON.stringify({ files }) },
      { args: ["url", "-"], stdin: JSON.stringify(prepared) },
    ]) {
      // 不让 execFile 异常或断言差异把签名输出带进测试日志。
      const { stdout, stderr } = await execute(args, stdin, credentials)
        .catch(() => assert.fail(args.join(" ") + " 出链失败"));
      assert.ok(!/X-Amz-/i.test(stderr) && Object.values(credentials).every(value => !stderr.includes(value)));
      const links = stdout.trimEnd().split(/\r?\n/);
      assert.equal(links.length, keys.length);
      assert.ok(links[0] === links[2]);
      for (const [i, value] of links.entries()) {
        const params = signed(value, keys[i]);
        assert.ok(params.get("X-Amz-Expires") === "900");
      }
    }
  });

  await t.test("路径和清单返回同一有序回执；指定版本换件后不能复用确认", async () => {
    assert.deepEqual(await run(["prepare", "refs.json"]), prepared);
    assert.deepEqual(await run(["put", files[0].path, json, files[2].path]), prepared);
    await rejected(["put", "--profile", "missing", json], /存储配置/);
    await rejected(["put", json, "../outside"], /第 2 .*相对文件路径/);
    await writeFile(paths[1], jpeg);
    await rejected(["prepare", list], /第 2 .*SHA-256/);
    // 第一项可签发，第二项换件时也不得输出部分链接。
    await rejected(["share", "--manifest", list], /第 2 .*SHA-256/, undefined, credentials);
  });

  await t.test("具名配置按受信根目录读取混合来源；默认配置不继承内容目录", async () => {
    // 指定根目录下的同名原件内容不同；两份内容均已在本机确认。
    const nested = join(dir.path, "nested");
    await mkdir(nested);
    await writeFile(join(nested, json), jpeg);
    await writeFile(join(profiles, "named.json"), JSON.stringify({
      ...profile, OBJECT_STORE_ROOT: nested, OBJECT_STORE_BLOBS: dir.path,
      // 非秘密哨兵：配置文件中的同名字段不能代替执行端授权。
      OBJECT_STORE_ACCESS_KEY_ID: "ignored", OBJECT_STORE_SECRET_ACCESS_KEY: "ignored",
    }));
    assert.deepEqual(await run(["put", "--profile", "named", json]), {
      files: 1, distinct: 1, bytes: jpeg.length, localHits: 1, confirmed: 0, keys: [keys[0]], objects: [refs[0]],
    });
    await rejected(["share", "--profile", "named", json], /凭据/);
    const content = { sha256: files[1].sha256, size: data[1].length };
    const mixed = JSON.stringify({ files: [{ ...files[0], path: json }, content, { ...files[0], path: json }] });
    const blob = join(dir.path, content.sha256);
    await writeFile(blob, data[1]);
    await rejected(["check", "-"], /BLOBS/, JSON.stringify({ files: [content] }));
    assert.deepEqual(await run(["--profile", "named", "check", "-"], mixed), stats);
    assert.deepEqual(await run(["prepare", "-", "--profile", "named"], mixed), prepared);
  });

  await t.test("用回执复查；缺少凭据或错传原件清单时不输出链接", async () => {
    const receipt = join(dir.path, "receipt.json");
    await writeFile(receipt, JSON.stringify(prepared));
    assert.deepEqual(await run(["resolve", receipt]), prepared);
    await rejected(["url", receipt], /凭据/);
    await rejected(["url", list], /仅接受对象引用/);
  });
});

test("内容目录以摘要定位，仍逐项核对实际字节和声称的长度", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-blob-"));
  const sha256 = hash("sha256", jpeg);
  const file = join(dir.path, sha256);
  const ref = { sha256, size: jpeg.length };
  const check = (files: unknown[]) => localBatch({ files }, { OBJECT_STORE_BLOBS: dir.path });
  await writeFile(file, jpeg);
  await assert.rejects(check([ref, { ...ref, size: ref.size + 1 }]), /第 2 .*size/);
  await assert.rejects(check([{ ...ref, path: "a" }]), /第 1 .*path/);
  await writeFile(file, Buffer.alloc(ref.size));
  await assert.rejects(check([ref]), /第 1 .*SHA-256/);
});

test("配置名只能选择本机条目，原件只能使用根目录内的相对路径", async () => {
  assert.throws(() => destination({ ...binding, OBJECT_STORE_ACCOUNT: "bad" }), /ACCOUNT/);
  if (process.platform === "win32") assert.throws(() => destination({ ...binding, OBJECT_STORE_INDEX: "/db" }), /INDEX/);
  for (const name of ["../default", "", "a".repeat(65)]) assert.throws(() => storageProfile(name), /配置名/);
  for (const path of [import.meta.filename, "../outside", "C:outside", ".", "a\0b"]) {
    await assert.rejects(localPaths([path], import.meta.dirname), /相对文件路径/);
  }
});
