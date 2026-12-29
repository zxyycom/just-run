import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { discover, queryDependencies } from "../../plugins/manager/discovery.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { withRuntime } from "../../plugins/sources/release.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

const windows = process.platform === "win32";
const source = "../feed/jr.yaml";
const action = { module: "mark.mjs#mark", schema: { type: "string" }, slots: ["/get"],
  callbacks: { "/get": { schema: true, resultSchema: false } }, example: "marker.mark hello" };
function edition(n: number, cli = 'console.log(JSON.stringify([' + n + ', ...process.argv.slice(2)]));\n') {
  const code = 'export const mark = value => ({v: ' + n + ', value});\nexport default () => ' + n + ';\n';
  const files = { "mark.mjs": code, "cli.mjs": cli };
  const version = n + ".0.0";
  const entries = Object.fromEntries(Object.entries(files).map(([file, text]) =>
    [file, { url: "./" + version + "/" + file, sha256: hash("sha256", text) }]));
  const doc = { name: "stamp", version, description: "标记版本", exports: {
    actions: { mark: action, version: "mark.mjs" }, cli: { stamp: "cli.mjs" },
  }, artifacts: { default: entries } };
  return { files, doc };
}

async function releaseFeed(t: TestContext, feed = "feed") {
  const { path, home, put, file } = await projectWorkspace(t);
  const manifest = file(feed + "/jr.yaml");
  const bin = file("home/bin");
  const launcher = (name: string) => join(bin, windows ? name + ".cmd" : name);
  const consumer = (name: string, ref: string) =>
    put(name + "/jr.yaml", { plugins: { marker: ref } });

  async function publish(n: number) {
    const { doc, files } = edition(n);
    for (const [name, code] of Object.entries(files)) await put(feed + "/" + doc.version + "/" + name, code);
    await put(feed + "/jr.yaml", doc);
    return doc;
  }

  async function linked(n: number, name: "stamp" | "jr" | "global-jr" = "stamp") {
    const { stdout } = await promisify(execFile)(windows ? process.env.ComSpec! : name,
      windows ? ["/d", "/c", name + '.cmd "two words"'] : ["two words"], {
        cwd: path, timeout: 10_000, windowsHide: true, windowsVerbatimArguments: windows,
        env: { PATH: [bin, dirname(process.execPath), ...(windows ? [] : ["/usr/bin", "/bin"])].join(delimiter) },
      });
    assert.deepEqual(JSON.parse(stdout), [n, "two words"]);
  }

  return { path, home, put, manifest, bin, launcher, consumer, publish, linked };
}

async function check(file: string, expected: number, alias = "marker.") {
  const { registry } = await loadActions(file);
  for (const key of ["mark", "version"]) assert.equal(registry.get(alias + key)?.version, expected + ".0.0", key);
  const tasks = expand({ tasks: [
    { id: "named", run: { ["$" + alias + "mark"]: "hello" } },
    { id: "default", run: { ["$" + alias + "version"]: {} } },
  ] }, registry);
  assert.deepEqual(await createRuntime(registry).run(tasks, "verify"), [
    { id: "named", result: { v: expected, value: "hello" } }, { id: "default", result: expected },
  ]);
}

test("安装明确拒绝旧 devPlugins，不写入锁", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("old/jr.yaml", { plugins: {}, devPlugins: { tool: "./tool.yaml" } });
  await assert.rejects(manageDependencies("install", {}, file), /devPlugins/);
  assert(!existsSync(join(dirname(file), "jr.lock")));
});

test("发行版动作的 hosted 非布尔值时不写入绑定和锁，修正后可安装同一版本", async t => {
  const { put, publish, manifest } = await releaseFeed(t);
  const original = "plugins: {}\n";
  const app = await put("app/jr.yaml", original);
  const doc = await publish(1);
  async function use(hosted: string | boolean) {
    await put("feed/jr.yaml", {
      ...doc, exports: { ...doc.exports, actions: { ...doc.exports.actions, mark: { ...action, hosted } } },
    });
    return manageDependencies("use", { target: manifest }, app);
  }
  await assert.rejects(use("true"), /exports\.actions\.mark\.hosted.*需要布尔值/);
  assert.equal(await readFile(app, "utf8"), original);
  assert(!existsSync(join(dirname(app), "jr.lock")));

  await use(true);
  const { pin } = await selectDependency(app, "stamp", source);
  assert.partialDeepStrictEqual(pin?.exports.actions, { mark: { hosted: true } });
});

test("update --latest 改写依赖版本后复查使用方 runtime，不兼容时清单和锁不变", t => withRuntime("1.0.0", async () => {
  const { put, publish } = await releaseFeed(t, "home/sources/local/stamp");
  const writeApp = (ref: string) => put("app/jr.yaml", {
    version: "1.0.0", runtime: { $ref: ref },
    plugins: { marker: { release: "stamp", version: "1.0.0" } },
  });
  const app = await writeApp("#/plugins/marker/version");
  const lock = join(dirname(app), "jr.lock");
  const snapshot = async () => ({ manifest: await readFile(app, "utf8"), lock: await readFile(lock, "utf8") });
  await publish(1);
  await manageDependencies("install", {}, app);
  const before = await snapshot();

  await publish(2);
  const update = () => manageDependencies("update", { target: "marker", latest: true }, app);
  await assert.rejects(update(), /runtime.*2\.0\.0.*当前 1\.0\.0/);
  assert.deepEqual(await snapshot(), before);

  await writeApp("#/version");
  await update();
  assert.partialDeepStrictEqual(await queryDependencies({ alias: "marker" }, app), { version: "2.0.0" });
}));

test("发行声明展开后超过 1 MiB，初装、更新和旧锁恢复都不能交付不可读的缓存", async t => {
  const { consumer, publish, put, manifest } = await releaseFeed(t);
  const app = await consumer("app", source);
  await publish(1);
  await manageDependencies("install", {}, app);
  const lock = join(dirname(app), "jr.lock");
  const previous = await readFile(lock, "utf8");

  const doc = await publish(2);
  // 一份约 540 KB 的 UTF-8 文本，内联两次才超过 1 MiB。
  const entry = { module: "mark.mjs", extra: "字".repeat(180_000) };
  await put("feed/jr.yaml", {
    ...doc, defs: { entry },
    exports: { actions: { first: "$/defs/entry", second: "$/defs/entry" } },
  });
  const fresh = await consumer("fresh", source);
  const freshLock = join(dirname(fresh), "jr.lock");
  const error = /安装清单.*jr\.yaml.*1 MiB/;
  // 只有 app 已锁定同源的第一版，能区分第二版没有入库和使用方本身没有选版权限。
  const notInstalled = () => assert.rejects(selectDependency(app, "marker", source, "2.0.0"), /未安装/);
  await assert.rejects(manageDependencies("install", {}, fresh), error);
  assert(!existsSync(freshLock));
  await notInstalled();
  await assert.rejects(manageDependencies("update", {}, app), error);
  assert.equal(await readFile(lock, "utf8"), previous);
  await notInstalled();
  await check(app, 1);

  // 模拟旧版本已经写出的锁；不让当前的发行读取逻辑决定旧锁中的内容。
  const marker = {
    ...doc, source, platform: "default", artifacts: doc.artifacts.default, plugins: {},
    exports: { actions: { first: entry, second: entry } },
  };
  const saved = JSON.stringify({ plugins: { marker } });
  await writeFile(freshLock, saved);
  await unlink(manifest);
  await assert.rejects(manageDependencies("install", { frozenLockfile: true }, fresh), error);
  assert.equal(await readFile(freshLock, "utf8"), saved);
  await notInstalled();
});

test("内联到长动作名后缓存清单展开超限，更新不切锁也不发布该版", async t => {
  const { consumer, publish, put } = await releaseFeed(t);
  const app = await consumer("app", source);
  await publish(1);
  await manageDependencies("install", {}, app);
  const lock = join(dirname(app), "jr.lock");
  const previous = await readFile(lock);

  const doc = await publish(2);
  // 源清单用短路径 /defs/a，内联后数组的每一项都要按长动作名计算来源路径。
  await put("feed/jr.yaml", {
    ...doc, defs: { a: { module: "mark.mjs", catalog: Array(1200).fill(0) } },
    exports: { actions: { ["x".repeat(8192)]: "$/defs/a" } },
  });
  await assert.rejects(manageDependencies("update", {}, app), /安装清单.*jr\.yaml.*展开超限/);
  assert.deepEqual(await readFile(lock), previous);
  await assert.rejects(selectDependency(app, "marker", source, "2.0.0"), /未安装/);
  await check(app, 1);
});

test("开发发行绑定与普通绑定同样安装、调用并在空缓存按锁恢复", async t => {
  const { home, put, path, publish } = await releaseFeed(t);
  const ordinary = await put("ordinary/jr.yaml", { plugins: { marker: { module: source, dev: false } } });
  const development = await put("development/jr.yaml", { plugins: { marker: { module: source, dev: true } } });
  await publish(1);
  for (const file of [ordinary, development]) await manageDependencies("install", {}, file);
  const ordinaryLock = await readFile(join(dirname(ordinary), "jr.lock"), "utf8");
  const devLock = await readFile(join(dirname(development), "jr.lock"), "utf8");
  assert.equal(devLock, ordinaryLock);
  assert(!devLock.includes('"dev"'));
  await check(ordinary, 1);
  await check(development, 1);
  await rename(home, join(path, "old-home"));
  for (const file of [ordinary, development]) {
    await manageDependencies("install", { frozenLockfile: true }, file);
    await check(file, 1);
  }
  assert.equal(await readFile(join(dirname(development), "jr.lock"), "utf8"), devLock);
});

test("递归安装与空缓存恢复保留发行声明，用户同名键不参与选源或平台选择", async t => {
  const { home, path, put, publish, manifest } = await releaseFeed(t);
  const app = await put("app/jr.yaml", { plugins: { marker: { module: source, localOnly: true } } });
  await publish(1);
  const { doc } = edition(1);
  const data = { commands: [false, null, 0, ""], path: "./absent.json" };
  const extra = { source: { custom: 1 }, sourceName: null, platform: "author", manifest: [], manifestFields: data };
  const child = { ...doc, ...extra, name: "inner", exports: { ...doc.exports, custom: { mark: data } } };
  const inner = await put("feed/inner.yaml", child);
  const parent = { ...doc, platform: null, plugins: { inner: { module: "./inner.yaml", config: data } } };
  await put("feed/jr.yaml", parent);
  await manageDependencies("install", {}, app);
  const lock = join(dirname(app), "jr.lock");
  const saved = await readFile(lock, "utf8");
  assert(!saved.includes("localOnly"));
  async function verify() {
    const { file, pin } = await selectDependency(app, "marker", source);
    assert.equal(pin?.source, manifest);
    const root = JSON.parse(await readFile(file, "utf8"));
    assert.equal(root.platform, null);
    assert.deepEqual(root.plugins, { inner: { module: inner, config: data } });
    const nested = await selectDependency(file, "inner", inner);
    assert.equal(nested.pin?.platform, "default");
    assert.equal(nested.pin?.source, inner);
    const installed = JSON.parse(await readFile(nested.file, "utf8"));
    for (const [key, value] of Object.entries(extra)) assert.deepEqual(installed[key], value, key);
    assert.deepEqual(installed.exports, child.exports);
    await check(file, 1, "inner.");
  }
  await verify();
  await rename(home, join(path, "old-home"));
  await put("feed/inner.yaml", { ...child, manifestFields: { ...data, commands: [null, false, 0, ""] } });
  await assert.rejects(manageDependencies("update", {}, app), /同版发行内容摘要不符/);
  await unlink(inner);
  await unlink(manifest);
  await manageDependencies("install", { frozenLockfile: true }, app);
  await verify();
  assert.equal(await readFile(lock, "utf8"), saved);
});

test("两项目独立选版；旧版缺件不得改用新版，发行清单离线时仍按锁修复", async t => {
  const { home, manifest, launcher, consumer, publish } = await releaseFeed(t);
  const a = await consumer("A", source);
  const b = await consumer("B", source);
  await publish(1);
  await assert.rejects(selectDependency(a, "marker", source), /global-jr install --in/);
  await assert.rejects(manageDependencies("install", { source: "local" }, a), /--source/);
  for (const file of [a, b]) await manageDependencies("install", {}, file);
  await check(b, 1);
  const { file: first } = await selectDependency(a, "marker", source);
  await publish(2);
  await manageDependencies("update", { target: "marker" }, b);
  await check(b, 2);
  await check(a, 1);
  const lock = join(dirname(a), "jr.lock");
  const before = await readFile(lock, "utf8");
  await manageDependencies("install", { target: manifest }, a);
  assert(!existsSync(join(home, "jr.lock")));
  assert(!existsSync(join(home, "jr.yaml")));
  await manageDependencies("use", { target: manifest });
  assert(!existsSync(launcher("stamp")));
  assert.equal(await readFile(lock, "utf8"), before);
  await assert.rejects(selectDependency(a, "marker", source, "3.0.0"), /global-jr install marker@3\.0\.0 --in/);
  await unlink(join(dirname(first), "mark.mjs"));
  await assert.rejects(selectDependency(a, "marker", source), /1\.0\.0.*feed.*global-jr install --in/);
  await unlink(manifest);
  await unlink(join(dirname(manifest), "1.0.0", "mark.mjs"));
  await manageDependencies("install", {}, a);
  await check(a, 1);
  await check(b, 2);
  assert.equal(await readFile(lock, "utf8"), before);
});

test("按别名临时选版时脚本和动作来自同一发行版，本地公开命令仍支持 jr --version", async t => {
  const { home, manifest, consumer, publish, put } = await releaseFeed(t);
  const app = await consumer("app", source);
  await publish(1);
  await manageDependencies("install", {}, app);
  const lock = join(dirname(app), "jr.lock");
  const original = await readFile(lock, "utf8");
  await publish(2);
  await manageDependencies("install", { target: manifest }, app);
  async function run(as: "jr" | "global-jr", ...args: string[]) {
    const { stdout } = await promisify(execFile)(process.execPath, [sourceLauncher, ...args], {
      cwd: dirname(app), timeout: 15_000, windowsHide: true,
      env: { JR_INVOKED_AS: as, JR_HOME: home, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot },
    });
    return JSON.parse(stdout);
  }
  const version = ["--version", "2.0.0"];
  assert.deepEqual(await run("global-jr", "exec", "--in", ".", ...version, "--from", "marker", "--", "stamp", "two words"),
    [2, "two words"]);
  const info = (...args: string[]) => run("global-jr", "show", "mark", "--from", "marker", "--in", ".", ...args);
  assert.partialDeepStrictEqual(await info(...version), {
    name: "marker.mark", kind: "action", provider: "stamp", version: "2.0.0", schema: action.schema,
  });
  assert.partialDeepStrictEqual(await info(), { name: "marker.mark", version: "1.0.0" });

  await put("app/jr.yaml", { plugins: { marker: source }, exports: { cli: { current: "$marker.version" } } });
  assert.equal(await run("jr", "--version", "marker@2.0.0", "current"), 2);
  assert.equal(await run("jr", "current"), 1);
  assert.equal(await readFile(lock, "utf8"), original);
});

test("不经目录链接创建启动器，不覆盖或删除已有的非受管命令", async t => {
  const { path, manifest, bin, launcher, publish } = await releaseFeed(t);
  await publish(2);
  await manageDependencies("use", { target: manifest });
  const link = launcher("stamp");
  await symlink(path, bin, windows ? "junction" : "dir");
  await assert.rejects(manageDependencies("link", { target: "stamp" }), /普通目录/);
  assert(!existsSync(link), "拒绝前不能经目录链接写入启动器");
  await unlink(bin);
  await mkdir(bin);
  await writeFile(link, "existing command");
  await assert.rejects(manageDependencies("link", { target: "stamp" }), /EEXIST/);
  await assert.rejects(manageDependencies("unlink", { target: "stamp" }), /不是 jr 链接/);
  assert.equal(await readFile(link, "utf8"), "existing command");
});

test("启动器保留带空格参数，只跟随所属项目更新；解除链接不影响发现", async t => {
  const { manifest, launcher, put, publish, linked } = await releaseFeed(t);
  await publish(2);
  await manageDependencies("use", { target: manifest });
  const link = launcher("stamp");
  await manageDependencies("link", { target: "stamp" });
  await linked(2);
  // 同一份第二版制品交给两个项目，只更新 stamp。
  const { doc } = edition(2);
  const copy = await put("feed/other.yaml", {
    ...doc, name: "other", description: "相同内容的独立项目", exports: { actions: doc.exports.actions },
  });
  await manageDependencies("use", { target: copy });
  await publish(3);
  await manageDependencies("update", { target: "stamp" });
  await linked(3);
  await manageDependencies("unlink", { target: "stamp" });
  assert(!existsSync(link));
  const projects = await queryDependencies({});
  assert(Array.isArray(projects));
  assert.deepEqual(new Set(projects.map(({ name, version, description }) => [name, version, description])), new Set([
    ["stamp", "3.0.0", "标记版本"], ["other", "2.0.0", "相同内容的独立项目"],
  ]));
  assert.deepEqual((await discover()).map(entry => entry.name), ["stamp"]);
});

test("普通项目可分别提供 jr 和 global-jr，独立链接和撤销，重名冲突保留原目标", async t => {
  const { put, publish, launcher, linked } = await releaseFeed(t);
  async function tool(name: string, command: string, version: number) {
    await publish(version);
    const { doc } = edition(version);
    return put("feed/" + name + ".yaml", { ...doc, name, exports: { cli: { [command]: "cli.mjs" } } });
  }
  const one = await tool("one", "jr", 1);
  await manageDependencies("use", { target: one });
  await manageDependencies("link", { target: "jr" });
  assert(!existsSync(launcher("global-jr")));
  await assert.rejects(manageDependencies("link", { target: "global-jr" }), /公开命令名/);
  await manageDependencies("use", { target: await tool("two", "global-jr", 2) });
  await manageDependencies("link", { target: "global-jr" });
  const duplicate = await tool("duplicate", "jr", 3);
  await assert.rejects(manageDependencies("use", { target: duplicate }), /命令重名：jr/);
  await linked(1, "jr");
  await manageDependencies("unlink", { target: "jr" });
  assert(!existsSync(launcher("jr")));
  await linked(2, "global-jr");
  await manageDependencies("unlink", { target: "global-jr" });
  assert(!existsSync(launcher("global-jr")));
});

test("HTTPS 更新：优先当前平台，中断、平台不匹配或摘要错误保留原锁，成功后可离线用内部依赖", async t => {
  const { consumer } = await releaseFeed(t);
  const url = "https://fixture.invalid/feed/jr.yaml";
  const remote = await consumer("remote", url);
  const current = edition(1);
  const next = edition(2, 'console.log("remote v2");\n');
  const platform = process.platform + "-" + process.arch;
  const broken = { "other-platform": next.doc.artifacts.default };
  let mode = "first";
  const cliDownloads = new Set<string>();
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    if (mode === "offline") throw new Error("离线");
    const { pathname: path } = new URL(new Request(...args).url);
    if (path === "/feed/jr.yaml") {
      const files = mode === "first" ? current.doc.artifacts.default : next.doc.artifacts.default;
      const artifacts = mode === "platform" ? broken : { [platform]: files, default: {} };
      return Response.json({ ...(mode === "first" ? current : next).doc, artifacts, plugins: { inner: "./child.yaml" } });
    }
    if (path === "/feed/child.yaml") return Response.json({ ...current.doc, name: "inner" });
    if (path === "/feed/2.0.0/cli.mjs") {
      cliDownloads.add(mode);
      if (mode === "interrupt") throw new Error("连接中断");
      if (mode === "digest") return new Response("wrong");
    }
    const match = /^\/feed\/([12])\.0\.0\/(mark|cli)\.mjs$/.exec(path);
    assert(match, path);
    const { files } = match[1] === "1" ? current : next;
    return new Response(match[2] === "mark" ? files["mark.mjs"] : files["cli.mjs"]);
  });
  await manageDependencies("install", {}, remote);
  const lock = join(dirname(remote), "jr.lock");
  const original = await readFile(lock, "utf8");
  assert.partialDeepStrictEqual(JSON.parse(original), { plugins: { marker: { exports: { actions: { mark: action } } } } });
  await check(remote, 1);
  for (const [fault, reason] of [["interrupt", /连接中断/], ["platform", /平台/], ["digest", /摘要/]] as const) {
    mode = fault;
    await assert.rejects(manageDependencies("update", {}, remote), reason);
    assert.equal(cliDownloads.has(fault), fault !== "platform", fault);
    assert.equal(await readFile(lock, "utf8"), original);
    await check(remote, 1);
  }
  mode = "success";
  await manageDependencies("update", {}, remote);
  mode = "offline";
  const { file: selected } = await selectDependency(remote, "marker", url);
  await check(remote, 2);
  await check(selected, 1, "inner.");
  assert(!(await loadActions(remote)).registry.has("marker.inner.mark"));
});
