import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { object } from "../../plugins/contracts/model.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { prepareObjects } from "../../plugins/extensions/object-store/objects.ts";
import type { Credentials } from "../../plugins/extensions/object-store/r2.ts";
import { destination } from "../../plugins/extensions/object-store/settings.ts";
import { localPaths } from "../../plugins/extensions/object-store/snapshots.ts";
import { attach } from "../hosting/attachment.ts";
import { hostFixture, waitForReceipt } from "../support/host.ts";
import { binding, expires, isolated, jpeg, launcher, offline, plugin } from "./object-store-fixture.ts";

test("在同一份 JR 构建产物上核对托管动作、命令与 Node 交付", async t => {
  const dir = await hostFixture(t);
  const dest = join(dir.path, "dist");
  const base = isolated(dir.path);
  await promisify(execFile)(process.execPath, [launcher, "build", dest], {
    cwd: plugin, windowsHide: true, signal: t.signal, timeout: 30_000,
    env: { ...base, JR_INVOKED_AS: "global-jr" },
  });
  await t.test("完整构建的 check 可随只读 YAML 组合预览、接入和核验附件", async t => {
    const report = await readDocument(join(dest, "build.json"));
    assert(object(report) && object(report.resources));
    // 用构建记录模拟已交付的清单，不重编所选动作，也不删同包资源。
    await dir.put("dist/jr.yaml", { exports: report.exports, resources: Object.keys(report.resources) });
    await dir.put("app/jr.yaml", {
      name: "demo", plugins: { store: "../dist/jr.yaml" },
      exports: {
        actions: { verifyFiles: { module: "./verify.yaml", readOnly: true } },
        services: { verify: { actions: ["verifyFiles"] } },
      },
    });
    await dir.put("app/verify.yaml", "run: {$store.check: {files: {$input: {}}}}");
    await dir.put("host.json", { state: "state.json", log: "access.log" });
    await mkdir(dir.file("blobs"));
    t.mock.property(process, "env", { ...base, OBJECT_STORE_BLOBS: dir.file("blobs") });
    const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("unexpected network"); });
    const host = await dir.open();
    t.after(dir.close);
    await attach(host, { manifest: "./app/jr.yaml", entry: "verify" });
    const ref = { sha256: hash("sha256", "hello"), size: 5 };
    const request = { run: { $verifyFiles: [ref, ref] } };
    await host.submit("missing", request);
    assert.equal((await waitForReceipt(host, "missing")).status, "failed");
    await dir.put("blobs/" + ref.sha256, "hello");
    await host.submit("ready", request);
    const [ready] = (await waitForReceipt(host, "ready")).items;
    assert(ready.status === "done" && "result" in ready);
    assert.deepEqual(ready.result, { files: 2, distinct: 1, bytes: 5 });
    assert.equal(fetch.mock.callCount(), 0);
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
  // 即使旧条目存在，制品也只能使用 Settings。
  await writeFile(join(profiles, "missing.json"), JSON.stringify(profile));
  await writeFile(join(profiles, "default.json"), JSON.stringify({ ...profile, OBJECT_STORE_BUCKET: "obsolete" }));
  const settings = join(dir.path, ".config/jr/settings");
  const store = join(settings, "@just-run/object-store");
  await mkdir(join(store, "profiles"), { recursive: true });
  const settingsData = { account: binding.OBJECT_STORE_ACCOUNT, bucket: binding.OBJECT_STORE_BUCKET,
    prefix: binding.OBJECT_STORE_PREFIX, scope: binding.OBJECT_STORE_SCOPE,
    index: file, credentials: { from: "fixture" } };
  await writeFile(join(store, "settings.yaml"), JSON.stringify(settingsData));
  await writeFile(join(settings, ".providers.yaml"), JSON.stringify({ providers: {
    fixture: { use: "env", with: { accessKeyId: "OBJECT_STORE_ACCESS_KEY_ID", secretAccessKey: "OBJECT_STORE_SECRET_ACCESS_KEY" },
      allow: [{ plugin: "@just-run/object-store", profile: "default", field: "credentials" }] },
  } }));
  const auth = { accessKeyId: randomUUID(), secretAccessKey: randomUUID() };
  const credentials = { OBJECT_STORE_ACCESS_KEY_ID: auth.accessKeyId, OBJECT_STORE_SECRET_ACCESS_KEY: auth.secretAccessKey };
  const execute = (args: string[], stdin?: string, supplied?: NodeJS.ProcessEnv, preload = offline) => {
    const result = promisify(execFile)(process.execPath, [preload, join(dest, "object.mjs"), ...args], {
      cwd: dir.path, windowsHide: true, signal: t.signal,
      env: { ...env, ...supplied }, timeout: 15_000,
    });
    result.child.stdin!.end(stdin);
    return result;
  };
  const run = async (args: string[], stdin?: string, supplied?: NodeJS.ProcessEnv): Promise<unknown> =>
    JSON.parse((await execute(args, stdin, supplied)).stdout);
  async function rejected(args: string[], reason: RegExp, stdin?: string, supplied?: typeof credentials) {
    await assert.rejects(execute(args, stdin, supplied), (error: unknown) => {
      assert.ok(error instanceof Error && "stdout" in error && "stderr" in error);
      assert.ok("code" in error && typeof error.code === "number" && error.code !== 0 && error.code !== 78);
      assert.ok(error.stdout === "");
      const message = String(error.stderr);
      assert.ok(!/sensitive-sample|样本|[a-f0-9]{64}|X-Amz-/i.test(message));
      assert.ok(Object.values(supplied ?? credentials).every(value => !message.includes(value)));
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
  for (const [i, path] of paths.entries()) await writeFile(path, data[i]);
  await writeFile(list, JSON.stringify({ files }));
  const stats = { files: 3, distinct: 2, bytes: jpeg.length + 4 };
  await t.test("默认配置与显式环境独立；随包样例可用，清单解析失败无原文", async () => {
    assert.deepEqual(await run(["check", list]), stats);
    const sample = join(dest, "files.yaml");
    assert.deepEqual(await run(["check", "--env", sample], undefined, { OBJECT_STORE_ACCOUNT: undefined }),
      { files: 1, distinct: 1, bytes: 5 });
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
  await using batch = await localPaths(files.map(item => item.path), dir.path);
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
  function signed(value: string, key: string, { accessKeyId, secretAccessKey }: Credentials = auth) {
    assert.ok(URL.canParse(value));
    const url = new URL(value);
    assert.ok(url.origin === target.endpoint && url.pathname === "/fixture/" + key);
    assert.ok(url.searchParams.get("X-Amz-Credential")?.startsWith(accessKeyId + "/"));
    assert.ok(url.searchParams.get("X-Amz-Signature") && !value.includes(secretAccessKey));
    return url.searchParams;
  }

  await t.test("独立 Node 客户端：条件写入后命中，移走原件仍可用单项回执出链", async t => {
    const requests: Request[] = [];
    let deleted = false;
    t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
      const request = new Request(...args);
      requests.push(request);
      if (request.method === "GET") return deleted ? new Response(null, { status: 404 }) : new Response(jpeg);
      if (request.method === "HEAD") return new Response(null, { status: 404 });
      return new Response(null, { headers: {
        date: new Date().toUTCString(), "x-amz-expiration": 'expiry-date="' + new Date(expires()).toUTCString() + '"',
      } });
    });
    // 损坏默认设置并移除 PATH；显式入口仍可工作，且优先使用显式的一对凭据。
    const settingsFile = join(store, "settings.yaml");
    await writeFile(settingsFile, "[");
    t.after(() => writeFile(settingsFile, JSON.stringify(settingsData)));
    t.mock.property(process, "env", { ...base, ...credentials, PATH: "" });
    const { createObjectStore }: typeof import("../../plugins/extensions/object-store/access.ts") =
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
    const fromEnv = createObjectStore({ ...options, accessKeyId: undefined, secretAccessKey: undefined });
    signed(await fromEnv.url(receipt), keys[0]);
    const empty = createObjectStore({ ...options, index: join(dir.path, "empty.sqlite") });
    await assert.rejects(empty.url(receipt), /缺失/);
    assert.deepEqual(requests.map(r => r.method), ["HEAD", "PUT", "HEAD"]);
    for (const [i, reader] of [client, empty].entries()) {
      const copy = join(dir.path, "restored-" + i);
      assert.deepEqual(await reader.fetch(receipt, copy), { path: copy, size: jpeg.length, sha256: refs[0].sha256 });
      assert.deepEqual(await readFile(copy), jpeg);
    }
    assert.deepEqual(requests.slice(3).map(r => [r.method, r.redirect]), [["GET", "error"], ["GET", "error"]]);
    // 即使确认仍命中，远端也可能已删件。取回不能补传或留下空文件。
    deleted = true;
    const before = await readdir(dir.path);
    await assert.rejects(client.fetch(receipt, join(dir.path, "missing.bin")), /GET.*404.*缺失/);
    assert.deepEqual(requests.slice(5).map(r => r.method), ["GET"]);
    assert.deepEqual(await readdir(dir.path), before);
  });

  await t.test("CLI 从标准输入取回单件，不要求原件、索引或分享期限", async () => {
    const input = JSON.stringify({ objects: [refs[0]] });
    const mock = `
      globalThis.fetch = async (url, init) => {
        if (init.method !== "GET" || init.redirect !== "error" ||
          new URL(url).pathname !== ${JSON.stringify("/fixture/" + keys[0])}) process.exit(78);
        return new Response(Buffer.from("${jpeg.toString("hex")}", "hex"));
      };
    `;
    const output = "restored.jpg";
    const { stdout, stderr } = await execute(["fetch", "--env", "-", output], input, {
      ...credentials, OBJECT_STORE_ROOT: undefined, OBJECT_STORE_INDEX: join(dir.path, "missing", "index"),
    }, "--import=data:text/javascript," + encodeURIComponent(mock));
    const path = join(dir.path, output);
    assert.deepEqual(JSON.parse(stdout), { path, sha256: refs[0].sha256, size: jpeg.length });
    assert.ok(!stderr.includes("X-Amz-"));
    await rejected(["fetch", "-", output], /目标已存在/, input);
    await rejected(["fetch", "-", "other"], /单个/, JSON.stringify(prepared));
    await rejected(["fetch", "-", "other"], /授权域/, JSON.stringify({ objects: [{ ...refs[0], key: "other" }] }));
    assert.deepEqual(await readFile(path), jpeg);
  });

  await t.test("按执行环境调高位置上限后，33 个重复位置可复查并按参数出链", async () => {
    const files = Array(33).fill({ path: json });
    const input = JSON.stringify({ files });
    await rejected(["check", "-"], /maxFiles=32/, input);
    const override = {
      ...credentials, OBJECT_STORE_MAX_FILES: "64", OBJECT_STORE_INDEX: file,
      OBJECT_STORE_ROOT: dir.path, OBJECT_STORE_DEFAULT_TTL: "1h",
    };
    const stats = { files: 33, distinct: 1, bytes: data[1].length };
    assert.deepEqual(await run(["check", "--env", "-"], input, override), stats);
    const receipt = await run(["prepare", "--env", "-"], input, override);
    assert.deepEqual(receipt, { ...stats, localHits: 1, confirmed: 0, objects: Array(33).fill(refs[1]), keys: Array(33).fill(keys[1]) });
    const text = JSON.stringify(receipt);
    assert.deepEqual(await run(["resolve", "--env", "-"], text, override), receipt);
    for (const [args, seconds] of [[["url", "--env", "-"], "3600"], [["url", "--env", "-", "--ttl", "5m"], "300"]] as const) {
      const result = await execute([...args], text, override).catch(() => assert.fail("重复位置出链失败"));
      const lines = result.stdout.trimEnd().split(/\r?\n/);
      assert.equal(lines.length, 33);
      assert.equal(new Set(lines).size, 1);
      assert.equal(signed(lines[0], keys[1]).get("X-Amz-Expires"), seconds);
    }
    await rejected(["share", json, "--ttl", "2d"], /maxTTL/);
    await rejected(["share", json, "--ttl", "0m"], /ttl/);
    const result = await execute(["share", json, "--ttl", "2h"], undefined, credentials)
      .catch(() => assert.fail("按时长分享失败"));
    assert.equal(signed(result.stdout.trim(), keys[1]).get("X-Amz-Expires"), "7200");
  });

  await t.test("一步交付路径或清单与分步出链均按序输出，重复内容复用同一链接", async () => {
    for (const { args, stdin } of [
      { args: ["share", files[0].path, json, files[2].path] },
      { args: ["share", "--manifest", "-"], stdin: JSON.stringify({ files }) },
      { args: ["url", "-"], stdin: JSON.stringify(prepared) },
    ]) {
      // 不让 execFile 异常或断言差异把签名输出带进测试日志。
      const { stdout, stderr } = await execute(args, stdin, credentials)
        .catch(() => assert.fail(args[0] + " 出链失败"));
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
    await rejected(["put", "--profile", "missing", json], /settings init <挂载名> --scope user --profile <配置名>/);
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
    await writeFile(join(store, "profiles/named.yaml"), JSON.stringify({
      ...settingsData, root: nested, blobs: dir.path,
    }));
    assert.deepEqual(await run(["put", "--profile", "named", json]), {
      files: 1, distinct: 1, bytes: jpeg.length, localHits: 1, confirmed: 0, keys: [keys[0]], objects: [refs[0]],
    });
    await rejected(["share", "--profile", "named", json], /受信绑定与授权/, undefined, credentials);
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

  await t.test("默认 CLI 和独立 Node 共用绑定，显式 --env 不读取它", async () => {
    const providers = join(settings, ".providers.yaml");
    const fixture = (name: string, allow: unknown[]) => writeFile(providers, JSON.stringify({
      providers: { fixture: { use: "env", with: { accessKeyId: name, secretAccessKey: "BINDING_SECRET" }, allow } },
    }));
    const allow = [{ plugin: "@just-run/object-store", profile: "default", field: "credentials" }];
    const script = `
      import { readFileSync } from "node:fs";
      import { openObjectStore } from ${JSON.stringify(pathToFileURL(join(dest, "defaults.mjs")).href)};
      const store = await openObjectStore();
      const receipt = JSON.parse(readFileSync(0, "utf8"));
      process.stdout.write(await store.url(receipt));
    `;
    const bound = { first: { accessKeyId: randomUUID(), secretAccessKey: randomUUID() }, second: randomUUID() };
    const supplied = { ...credentials, BINDING_FIRST: bound.first.accessKeyId, BINDING_SECOND: bound.second,
      BINDING_SECRET: bound.first.secretAccessKey };
    const receipt = JSON.stringify({ objects: [refs[0]] });
    for (const [variable, accessKeyId] of [["BINDING_FIRST", bound.first.accessKeyId], ["BINDING_SECOND", bound.second]]) {
      await fixture(variable, allow);
      const cli = await execute(["url", "-"], receipt, supplied).catch(() => assert.fail("CLI 默认出链失败"));
      const task = promisify(execFile)(process.execPath, [offline, "--input-type=module", "-e", script], {
        cwd: dir.path, windowsHide: true, signal: t.signal, timeout: 15_000, env: { ...base, ...supplied, PATH: "" },
      });
      task.child.stdin!.end(receipt);
      const node = await task.catch(() => assert.fail("独立 Node 默认出链失败"));
      for (const result of [cli, node]) {
        signed(result.stdout.trimEnd(), keys[0], { accessKeyId, secretAccessKey: bound.first.secretAccessKey });
        assert.ok(!/X-Amz-/i.test(result.stderr) && Object.values(supplied).every(value => !result.stderr.includes(value)));
      }
    }
    await fixture("BINDING_FIRST", []);
    await rejected(["url", "-"], /受信绑定与授权/, receipt, supplied);
    assert.deepEqual(await run(["resolve", "-"], receipt), {
      files: 1, distinct: 1, bytes: refs[0].size, localHits: 1, confirmed: 0, keys: [keys[0]], objects: [refs[0]],
    });
    await writeFile(join(store, "settings.yaml"), "[sensitive-sample");
    assert.deepEqual(await run(["check", "--env", join(dest, "files.yaml")]), { files: 1, distinct: 1, bytes: 5 });
    await rejected(["check", list], /settings check <挂载名>/);
  });
});
