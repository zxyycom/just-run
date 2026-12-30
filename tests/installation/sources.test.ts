import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { manageDependencies as manage } from "../../plugins/install/install.ts";
import { dependencyCommands, discover } from "../../plugins/manager/discovery.ts";
import { runEnvironment } from "../../plugins/launcher/start.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { projectWorkspace } from "../support/workspace.ts";

const first = { name: "team", path: "feeds/one" };
const second = { name: "backup", path: "feeds/two" };
const index = "https://fixture.invalid/catalog/index.yaml";
const remote = { name: "mirror", url: index };
const manifest = "https://fixture.invalid/catalog/r7/jr.yaml";
const artifact = "https://fixture.invalid/catalog/r7/4.0.0/main.mjs";
const blocked = "https://fixture.invalid/catalog/blocked.yaml";

function edition(n: number, name = "stamp") {
  const version = n + ".0.0";
  const code = "console.log(" + n + ");\n";
  const entry = { url: "./" + version + "/main.mjs", sha256: hash("sha256", code) };
  const doc = { name, version, exports: { cli: { [name]: "main.mjs" } }, artifacts: { default: { "main.mjs": entry } } };
  return { code, doc };
}

async function fixture(t: TestContext) {
  const { path, file, put, home } = await projectWorkspace(t);
  const read = (name: string) => readFile(file(name), "utf8");
  const launcher = file(process.platform === "win32" ? "home/bin/stamp.cmd" : "home/bin/stamp");
  const configure = (...sources: (typeof first | typeof remote)[]) => put("home/sources.yaml", { sources });
  async function publish(path: string, n: number, fault?: "name" | "digest") {
    const { code, doc } = edition(n, fault === "name" ? "other" : "stamp");
    const base = "home/" + path + "/stamp/";
    await put(base + doc.version + "/main.mjs", fault === "digest" ? "changed" : code);
    await put(base + "jr.yaml", doc);
  }

  // 记录所有请求，即使被测代码捕获了意外请求的异常也不能漏报。
  const seen = new Set<string>();
  t.mock.method(globalThis, "fetch", async (...args: Parameters<typeof fetch>) => {
    const { method, url } = new Request(...args);
    seen.add(method + " " + url);
    const { doc, code } = edition(4);
    if (url === index) return Response.json({ plugins: { stamp: "r7/jr.yaml", absolute: manifest } });
    if (url === manifest) return Response.json(doc);
    if (url === artifact) return new Response(code);
    if (url === blocked) return Response.json({ ...doc, plugins: { child: { release: "helper", source: "team" } } });
    throw new Error("未声明的请求：" + url);
  });
  function requests(...urls: string[]) {
    assert.deepEqual(seen, new Set(urls.map(url => "GET " + url)));
    seen.clear();
  }
  t.after(() => requests());

  const state = async () => ({ manifest: await read("home/jr.yaml"), lock: await read("home/jr.lock") });
  function run(entry: string) {
    return execFileSync(process.execPath, [entry], {
      cwd: path, encoding: "utf8", windowsHide: true, timeout: 10_000, env: { JR_HOME: home, SystemRoot: process.env.SystemRoot },
    }).trim();
  }
  return { file, read, put, publish, configure, requests, state, run, launcher, home, path };
}

// 只在检查参数、作用域和退出状态时装配根命令树。
async function managementCli() {
  const tree = await commandTree(await readAll(join(import.meta.dirname, "../../jr.yaml")), "global-jr");
  return async (args: string[], error?: RegExp) => {
    const result = await runEnvironment(args, "global", argv => runStructuredCommand(tree, argv));
    const context = args.join(" ") + "\n" + result.stderr;
    assert.equal(result.exitCode, error ? 1 : 0, context);
    if (error) {
      assert.equal(result.stdout, "", context);
      assert.match(result.stderr, error, context);
    }
  };
}

test("旧发行名只在读取时归一化，新旧键冲突不能改锁", async t => {
  const { publish, put, read } = await fixture(t);
  await publish("sources/local", 1);
  const legacy = "plugins: {marker: {project: stamp}} # keep\n";
  const manifest = await put("app/jr.yaml", legacy);
  await manage("install", {}, manifest);
  const saved = await read("app/jr.lock");
  assert.equal(await read("app/jr.yaml"), legacy);
  assert.deepEqual((await readAll(manifest)).refs.marker, { release: "stamp" });
  await put("app/jr.yaml", legacy.replace("project:", "release:"));
  await manage("install", { frozenLockfile: true }, manifest);
  assert.equal(await read("app/jr.lock"), saved);
  await put("app/jr.yaml", "plugins: {marker: {project: stamp, release: stamp}}");
  await assert.rejects(manage("install", {}, manifest), /release.*project.*同时/);
  assert.equal(await read("app/jr.lock"), saved);
});

test("local 优先于 official，预取不改声明、锁和直链，移走发行源仍可启用指定版", async t => {
  const { file, state, publish, launcher } = await fixture(t);
  const cli = await managementCli();
  await publish("sources/local", 1);
  await publish("sources/official", 9);
  await cli(["install", "stamp"]);
  assert(!existsSync(file("home/jr.yaml")));
  assert(!existsSync(file("home/jr.lock")));
  assert.deepEqual(await discover(), []);
  await cli(["use", "stamp"]);
  assert.deepEqual((await readAll(file("home/jr.yaml"))).doc.plugins, { stamp: { release: "stamp", version: "^1.0.0" } });
  assert(!existsSync(launcher));
  await cli(["link", "stamp"]);
  const before = await state(), link = await readFile(launcher);
  const target = ["stamp@9.0.0", "--source", "official"];
  await cli(["install", ...target]);
  assert.deepEqual(await state(), before);
  assert.deepEqual(await readFile(launcher), link);
  assert.equal((await discover())[0].version, "1.0.0");
  await rename(file("home/sources"), file("offline"));
  await cli(["use", ...target]);
  assert.partialDeepStrictEqual((await readAll(file("home/jr.yaml"))).refs.stamp, { source: "official", version: "9.0.0" });
  assert.equal((await discover())[0].version, "9.0.0");
});

test("首个命中的项目名或摘要不符时停止，不登记后备源的同名项目", async t => {
  const { file, publish, configure } = await fixture(t);
  await configure(first, remote);
  for (const [fault, reason] of [["name", /项目名不符.*stamp/], ["digest", /main\.mjs.*摘要不符/]] as const) {
    await publish(first.path, 1, fault);
    await assert.rejects(manage("use", { target: "stamp" }), reason);
    assert(!existsSync(file("home/jr.yaml")));
    assert(!existsSync(file("home/jr.lock")));
  }
});

test("项目锁按别名保留逻辑源，空缓存异地补件，更新失败保留可运行的旧版", async t => {
  const { file, put, read, run, publish, configure, home, path } = await fixture(t);
  await configure({ name: "empty", path: "feeds/empty" }, first, second, remote);
  await publish(first.path, 1);
  await publish(second.path, 9);
  const app = "plugins: {marker: {release: stamp}, alt: {release: stamp, source: backup}}";
  await manage("install", {}, await put("before/jr.yaml", app));
  const saved = await read("before/jr.lock");
  assert(!saved.includes(basename(path)), "项目锁含本机临时路径");

  // 只带走项目清单和锁；第二台机器上原来排第一的源已换目录、换顺序并发布了新版。
  await rename(home, file("offline"));
  const next = await put("after/jr.yaml", app);
  await put("after/jr.lock", saved);
  const moved = { name: "team", path: "feeds/moved" };
  await configure(second, remote, moved);
  await publish(second.path, 9);
  await publish(moved.path, 1);
  await publish(moved.path, 2);
  await manage("install", {}, next);
  assert.equal(await read("after/jr.lock"), saved);
  assert.equal((await dependencyCommands(await readAll(next), "marker"))[0].version, "1.0.0");
  await publish(second.path, 10);
  const cli = await managementCli();
  const update = ["update", "--in", file("after"), "marker"];
  await cli(update);
  const updated = await read("after/jr.lock");
  assert.partialDeepStrictEqual(JSON.parse(updated), { plugins: {
    marker: { sourceName: "team", version: "2.0.0" }, alt: { sourceName: "backup", version: "9.0.0" },
  } });
  assert.equal((await dependencyCommands(await readAll(next), "alt"))[0].version, "9.0.0");
  assert(!updated.includes(basename(path)), "更新后项目锁含本机临时路径");
  await publish(moved.path, 3, "digest");
  await cli(update, /main\.mjs.*摘要不符/);
  assert.equal(await read("after/jr.yaml"), app);
  assert.equal(await read("after/jr.lock"), updated);
  const [marker] = await dependencyCommands(await readAll(next), "marker", "stamp");
  assert(marker?.kind === "cli" && marker.name === "stamp");
  assert.equal(run(marker.entry), "2");
});

test("预取再启用的目录源可原版更新，传递依赖换址或缺件时保留原锁和入口", async t => {
  const { file, put, state, run, publish, configure } = await fixture(t);
  const suite = first.path + "/suite", backup = second.path + "/suite";
  async function publishSuite(dir: string, n: number, stamp = "./stamp/jr.yaml") {
    const { doc, code } = edition(n, "suite");
    await put("home/" + dir + "/jr.yaml", { ...doc, plugins: { stamp } });
    await put("home/" + dir + "/" + doc.version + "/main.mjs", code);
  }
  await configure(first, second);
  await publishSuite(suite, 1);
  await publish(suite, 3);
  const target = { target: "suite", source: first.name };
  await manage("install", target);
  await manage("use", target);
  const before = await state();
  assert.partialDeepStrictEqual(JSON.parse(before.lock), {
    plugins: { suite: { sourceName: first.name, version: "1.0.0", plugins: { stamp: { version: "3.0.0" } } } },
  });
  await manage("update", { target: "suite" });
  assert.deepEqual(await state(), before);

  // 同样的子项目换了实际来源，不能因已缓存相同内容而接受。
  await publish(first.path, 3);
  await publishSuite(suite, 1, "../stamp/jr.yaml");
  await assert.rejects(manage("update", { target: "suite" }), /同版发行内容摘要不符/);
  assert.deepEqual(await state(), before);
  for (const dir of [suite, backup]) {
    await publishSuite(dir, 2);
    await publish(dir, 4);
  }
  await rename(file("home/" + suite + "/stamp/4.0.0/main.mjs"), file("withheld.mjs"));
  await assert.rejects(manage("update", { target: "suite", latest: true }), /stamp@4\.0\.0.*ENOENT.*main\.mjs/);
  assert.deepEqual(await state(), before);
  await rename(file("home/feeds"), file("offline"));
  const [active] = await discover(undefined, undefined, "suite");
  assert(active.kind === "cli" && active.name === "suite");
  assert.equal(run(active.entry), "1");
});

test("父项目换版后仍按原锁核对传递依赖，改别名、加层和清空缓存都不能同版换件", async t => {
  const { file, put, state, configure } = await fixture(t);
  let feed = first;
  async function publish(dir: string, version: string, n: number, plugins: Record<string, string> = {}) {
    const name = basename(dir);
    const base = "home/" + feed.path + "/" + dir + "/";
    const { code, doc } = edition(n, name);
    const entry = { url: "./main.mjs", sha256: hash("sha256", code) };
    await put(base + "jr.yaml", { name, versions: { [version]: "./" + version + "/jr.yaml" } });
    await put(base + version + "/jr.yaml", { ...doc, version, plugins, artifacts: { default: { "main.mjs": entry } } });
    await put(base + version + "/main.mjs", code);
  }
  const stamp = "../../stamp/jr.yaml";
  await configure(feed);
  await publish("stamp", "3.0.0", 3);
  await publish("suite", "1.0.0", 1, { marker: stamp });
  await manage("use", { target: "suite", source: first.name });
  const before = await state();
  const update = () => manage("update", { target: "suite" });
  const conflict = /stamp@3\.0\.0.*同版发行内容摘要不符/;
  await publish("suite", "1.1.0", 2, { marker: stamp });
  await publish("stamp", "3.0.0", 9);
  await assert.rejects(update(), conflict);
  assert.deepEqual(await state(), before);
  // 移走版本缓存，后续拒绝只能来自原锁，不能依赖热缓存替它核对子件。
  await rename(file("home/cache"), file("previous-cache"));
  feed = { ...first, path: "feeds/moved" };
  await rename(file("home/" + first.path), file("home/" + feed.path));
  await configure(feed);
  await publish("bridge", "2.0.0", 4, { renamed: stamp });
  await publish("suite", "1.1.0", 2, { helper: "../../bridge/jr.yaml" });
  await assert.rejects(update(), conflict);
  assert.deepEqual(await state(), before);
  await manage("install", { frozenLockfile: true });
  assert.equal((await discover())[0].version, "1.0.0");

  // 原址保留旧内容；同名同版的另一份发行源可以有不同制品。
  await publish("stamp", "3.0.0", 3);
  await publish("other/stamp", "3.0.0", 9);
  await publish("bridge", "2.0.0", 4, { renamed: stamp, other: "../../other/stamp/jr.yaml" });
  await update();
  assert.equal((await discover())[0].version, "1.1.0");
  const updated = await state();
  await rename(file("home/cache"), file("next-cache"));
  await publish("suite", "1.2.0", 5, { direct: stamp });
  await publish("stamp", "3.0.0", 9);
  await assert.rejects(update(), conflict);
  assert.deepEqual(await state(), updated);
  await publish("stamp", "3.1.0", 9);
  await update();
  assert.equal((await discover())[0].version, "1.2.0");
  assert.partialDeepStrictEqual(JSON.parse((await state()).lock), {
    plugins: { suite: { plugins: { direct: { version: "3.1.0" } } } },
  });
});

test("无锁冻结安装拒绝；具名开发绑定跨版更新保留 dev，锁仍是纯来源", async t => {
  const { file, put, read, publish, configure } = await fixture(t);
  const cli = await managementCli();
  await configure(first);
  await publish(first.path, 1);
  const app = await put("dev-app/jr.yaml", `defs: {tool: {release: stamp, version: ^1.0.0, dev: true}}
plugins:
  marker: {release: stamp, version: ^1.0.0, source: team, dev: true}
  stamp: $/defs/tool
`);
  const scope = ["--in", file("dev-app")];
  await cli(["install", ...scope, "--frozen-lockfile"], /--frozen-lockfile.*锁定版本/);
  assert(!existsSync(file("dev-app/jr.lock")));
  await cli(["install", ...scope]);
  assert.equal((await dependencyCommands(await readAll(app), "marker"))[0].version, "1.0.0");
  await publish(first.path, 2);
  await cli(["update", "--latest", ...scope]);
  const { plugins } = await readAll(app);
  assert.deepEqual(plugins.marker, { release: "stamp", version: "^2.0.0", source: "team", dev: true });
  assert.deepEqual(plugins.stamp, { release: "stamp", version: "^2.0.0", dev: true });
  const lock = await read("dev-app/jr.lock");
  assert(!lock.includes('"dev"'));
  await cli(["remove", "stamp", ...scope]);
  const remaining = await readAll(app);
  assert.deepEqual(remaining.plugins, { marker: plugins.marker });
  assert.equal((await dependencyCommands(remaining, "marker"))[0].version, "2.0.0");
});

test("迁移目录源后保留受管链接的归属，同版换件仍须拒绝", async t => {
  const { configure, file, put, publish, state, launcher } = await fixture(t);
  const target = { target: "stamp" };
  await configure(first);
  await publish(first.path, 1);
  await manage("use", target);
  await manage("link", target);
  assert(existsSync(launcher));
  const moved = { ...first, path: "feeds/relocated" };
  await configure(moved);
  await rename(file("home/" + first.path), file("home/" + moved.path));
  await manage("install", {});
  const before = await state(), link = await readFile(launcher);
  assert(!before.lock.includes("relocated"), "锁保留逻辑来源");
  const { doc } = edition(1);
  const changed = "console.log(2);";
  doc.artifacts.default["main.mjs"].sha256 = hash("sha256", changed);
  await put("home/" + moved.path + "/stamp/jr.yaml", doc);
  await put("home/" + moved.path + "/stamp/1.0.0/main.mjs", changed);
  await assert.rejects(manage("update", target), /同版发行内容摘要不符/);
  assert.deepEqual(await state(), before);
  assert.deepEqual(await readFile(launcher), link);
  assert.equal((await discover())[0].version, "1.0.0");
  await manage("remove", target);
  assert(!existsSync(launcher));
});

test("指定空源不回退；索引只取命中条目的相对清单和制品", async t => {
  const { configure, requests, read } = await fixture(t);
  await configure(remote, second);
  await assert.rejects(manage("install", { target: "stamp", source: "backup" }), /stamp.*未找到.*backup/);
  requests();
  await assert.rejects(manage("install", { target: "unlisted" }), /unlisted.*未找到.*mirror/);
  requests(index);
  await assert.rejects(manage("install", { target: "absolute" }), /索引.*相对/);
  requests(index);
  await manage("use", { target: "stamp" });
  requests(index, manifest, artifact);
  const lock: unknown = JSON.parse(await read("home/jr.lock"));
  assert.partialDeepStrictEqual(lock, { plugins: { stamp: { source: manifest, sourceName: "mirror" } } });
  assert.equal((await discover())[0].version, "4.0.0");
});

test("远端发行清单不能按名引用本机依赖", async t => {
  const { put, configure, requests } = await fixture(t);
  await configure(first);
  const { code, doc } = edition(1, "helper");
  await put("home/feeds/one/helper/jr.yaml", doc);
  await put("home/feeds/one/helper/1.0.0/main.mjs", code);
  await assert.rejects(manage("install", { target: blocked }), /按名称引用.*本地使用方|发行依赖需要清单地址/);
  requests(blocked);
});

test("项目源码依赖和全局直装的文件、HTTPS 清单均不经过源索引", async t => {
  const { put, configure, requests } = await fixture(t);
  await configure(remote);
  const app = await put("app/jr.yaml", "plugins: {live: ../author/jr.yaml}");
  await put("author/jr.yaml", "exports: {cli: {show: ./show.mjs}}");
  const script = await put("author/show.mjs", "console.log('source');");
  await manage("install", {}, app);
  const [live] = await dependencyCommands(await readAll(app), "live");
  assert.equal(live.entry, script);
  const { code, doc } = edition(5, "direct");
  const direct = await put("direct/jr.yaml", doc);
  await put("direct/5.0.0/main.mjs", code);
  await manage("use", { target: direct });
  requests();
  await manage("use", { target: manifest });
  requests(manifest, artifact);
  assert.deepEqual((await discover()).map(item => [item.name, item.version]).sort(), [["direct", "5.0.0"], ["stamp", "4.0.0"]]);
});
