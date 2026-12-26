import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { dependencyCommands, discover } from "../../plugins/manager/discovery.ts";
import { runEnvironment } from "../../plugins/launcher/start.ts";
import { readProjectDefinition } from "../../plugins/project/manifest.ts";
import { commandTree, runStructuredCommand } from "../../plugins/project/loader.ts";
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
    if (url === blocked) return Response.json({ ...doc, plugins: { child: { project: "helper", source: "team" } } });
    throw new Error("未声明的请求：" + url);
  });
  function requests(...urls: string[]) {
    assert.deepEqual(seen, new Set(urls.map(url => "GET " + url)));
    seen.clear();
  }
  t.after(() => requests());

  // 参数和作用域走真实管理命令树；只在核对实际选中的制品时启动子进程。
  const project = await readProjectDefinition(join(import.meta.dirname, "../../jr.yaml"));
  const tree = await commandTree(project, "global-jr");
  async function manage(args: string[], error?: RegExp) {
    const result = await runEnvironment(args, "global", argv => runStructuredCommand(tree, argv));
    const context = args.join(" ") + "\n" + result.stderr;
    assert.equal(result.exitCode, error ? 1 : 0, context);
    if (error) {
      assert.equal(result.stdout, "", context);
      assert.match(result.stderr, error, context);
    }
  }
  async function run(name: string, app?: { file: string; alias: string }) {
    const commands = app
      ? await dependencyCommands(await readProjectDefinition(app.file), app.alias, name)
      : await discover(undefined, undefined, name);
    const command = commands.find(entry => entry.name === name);
    assert(command?.kind === "cli", name);
    return execFileSync(process.execPath, [command.entry], {
      cwd: path, encoding: "utf8", windowsHide: true, timeout: 10_000, env: { JR_HOME: home, SystemRoot: process.env.SystemRoot },
    }).trim();
  }
  return { file, read, put, publish, configure, requests, manage, run, launcher, home, path };
}

test("默认源中 local 优先于 official，下载不切换版本，显式启用后才切换", async t => {
  const { file, manage, run, publish, launcher } = await fixture(t);
  await publish("sources/local", 1);
  await publish("sources/official", 9);
  await manage(["install", "stamp"]);
  assert(!existsSync(file("home/jr.lock")));
  await manage(["use", "stamp"]);
  await manage(["link", "stamp"]);
  assert(existsSync(launcher));
  assert.equal(await run("stamp"), "1");
  await manage(["install", "stamp@9.0.0", "--source", "official"]);
  assert.equal(await run("stamp"), "1");
  await manage(["use", "stamp@9.0.0", "--source", "official"]);
  assert.equal(await run("stamp"), "9");
});

test("跳过未收录的目录，按首个命中安装；重排后重装保版、更新沿用该源", async t => {
  const { manage, run, publish, configure } = await fixture(t);
  await publish(first.path, 1);
  await publish(second.path, 9);
  await configure({ name: "empty", path: "feeds/empty" }, first, second, remote);
  await manage(["use", "stamp"]);
  assert.equal(await run("stamp"), "1");
  await publish(first.path, 2);
  await configure(second, remote, first);
  await manage(["install"]);
  assert.equal(await run("stamp"), "1");
  await manage(["update", "stamp", "--latest"]);
  assert.equal(await run("stamp"), "2");
});

test("指定源只查该源，缺项也不回退", async t => {
  const { manage, run, publish, configure } = await fixture(t);
  await configure(remote, first, second);
  await publish(first.path, 1);
  await manage(["install", "stamp", "--source", "backup"], /stamp.*未找到.*backup/);
  await publish(second.path, 9);
  await manage(["use", "stamp", "--source", "backup"]);
  assert.equal(await run("stamp"), "9");
});

test("首个命中的项目名或摘要不符时停止，不登记后备源的同名项目", async t => {
  const { file, manage, publish, configure } = await fixture(t);
  await configure(first, remote, second);
  await publish(second.path, 9);
  await publish(first.path, 1, "name");
  await manage(["install", "stamp"], /项目名不符.*stamp/);
  assert(!existsSync(file("home/jr.lock")));
  await publish(first.path, 1, "digest");
  await manage(["install", "stamp"], /main\.mjs.*摘要不符/);
  assert(!existsSync(file("home/jr.lock")));
});

test("项目锁按别名保留逻辑源，空缓存异地补件，更新失败保留可运行的旧版", async t => {
  const { file, put, read, manage, run, publish, configure, home, path } = await fixture(t);
  await configure(first, second);
  await publish(first.path, 1);
  await publish(second.path, 9);
  const app = "plugins: {marker: {project: stamp}, alt: {project: stamp, source: backup}}";
  await put("before/jr.yaml", app);
  await manage(["install", "--project", file("before")]);
  const saved = await read("before/jr.lock");
  assert(!saved.includes(basename(path)), "项目锁含本机临时路径");

  // 只带走项目清单和锁；第二台机器上原来排第一的源已换目录、换顺序并发布了新版。
  await rename(home, file("offline"));
  const next = await put("after/jr.yaml", app);
  await put("after/jr.lock", saved);
  const moved = { name: "team", path: "feeds/moved" };
  await configure(second, moved);
  await publish(second.path, 9);
  await publish(moved.path, 1);
  await publish(moved.path, 2);
  await manage(["install", "--project", file("after")]);
  const marker = { file: next, alias: "marker" };
  assert.equal(await run("stamp", marker), "1");
  await publish(second.path, 10);
  const update = ["update", "--project", file("after"), "marker"];
  await manage(update);
  assert.equal(await run("stamp", marker), "2");
  assert.equal(await run("stamp", { file: next, alias: "alt" }), "9");
  const updated = await read("after/jr.lock");
  assert(!updated.includes(basename(path)), "更新后项目锁含本机临时路径");
  await publish(moved.path, 3, "digest");
  await manage(update, /main\.mjs.*摘要不符/);
  assert.equal(await read("after/jr.lock"), updated);
  assert.equal(await run("stamp", marker), "2");
});

test("具名开发绑定更新版本时保留 dev，锁仍是纯来源", async t => {
  const { file, put, read, manage, run, publish, configure } = await fixture(t);
  await configure(first);
  await publish(first.path, 1);
  const app = await put("dev-app/jr.yaml", `defs: {tool: {project: stamp, version: ^1.0.0, dev: true}}
plugins:
  marker: {project: stamp, version: ^1.0.0, source: team, dev: true}
  stamp: $/defs/tool
`);
  await manage(["install", "--project", file("dev-app")]);
  const marker = { file: app, alias: "marker" };
  assert.equal(await run("stamp", marker), "1");
  await publish(first.path, 2);
  await manage(["update", "--latest", "--project", file("dev-app")]);
  const { plugins } = await readProjectDefinition(app);
  assert.deepEqual(plugins.marker, { project: "stamp", version: "^2.0.0", source: "team", dev: true });
  assert.deepEqual(plugins.stamp, { project: "stamp", version: "^2.0.0", dev: true });
  const lock = await read("dev-app/jr.lock");
  assert(!lock.includes('"dev"'));
  await manage(["remove", "stamp", "--project", file("dev-app")]);
  assert.deepEqual((await readProjectDefinition(app)).plugins, { marker: plugins.marker });
  assert.equal(await run("stamp", marker), "2");
});

test("迁移目录源后保留受管链接的归属，同版换件仍须拒绝", async t => {
  const { configure, manage, run, put, publish, read, launcher } = await fixture(t);
  await configure(first);
  await publish(first.path, 1);
  await manage(["use", "stamp"]);
  await manage(["link", "stamp"]);
  assert(existsSync(launcher));
  const moved = { ...first, path: "feeds/relocated" };
  await configure(moved);
  await publish(moved.path, 1);
  await manage(["install"]);
  assert(existsSync(launcher));
  assert(!(await read("home/jr.lock")).includes("relocated"), "锁保留逻辑来源");
  const { doc } = edition(1);
  const changed = "console.log(2);";
  doc.artifacts.default["main.mjs"].sha256 = hash("sha256", changed);
  await put("home/" + moved.path + "/stamp/jr.yaml", doc);
  await put("home/" + moved.path + "/stamp/1.0.0/main.mjs", changed);
  await manage(["update", "stamp"], /同版发行内容摘要不符/);
  assert.equal(await run("stamp"), "1");
  await manage(["remove", "stamp"]);
  assert(!existsSync(launcher));
});

test("只请求固定索引和命中条目指向的发行清单、制品", async t => {
  const { manage, run, configure, requests } = await fixture(t);
  await configure(remote);
  await manage(["install", "unlisted"], /unlisted.*未找到.*mirror/);
  requests(index);
  await manage(["install", "absolute"], /索引.*相对/);
  requests(index);
  await manage(["use", "stamp"]);
  requests(index, manifest, artifact);
  assert.equal(await run("stamp"), "4");
});

test("远端发行清单不能按名引用本机依赖", async t => {
  const { put, manage, configure, requests } = await fixture(t);
  await configure(first);
  const { code, doc } = edition(1, "helper");
  await put("home/feeds/one/helper/jr.yaml", doc);
  await put("home/feeds/one/helper/1.0.0/main.mjs", code);
  await manage(["install", blocked], /按名称引用.*本地使用方|发行依赖需要清单地址/);
  requests(blocked);
});

test("本地源码依赖与直装路径、HTTPS 清单共存，均不经过源索引", async t => {
  const { file, manage, run, put, configure, requests } = await fixture(t);
  await configure(remote);
  const app = await put("app/jr.yaml", "plugins: {live: ../author/jr.yaml}");
  await put("author/jr.yaml", "exports: {cli: {show: ./show.mjs}}");
  await put("author/show.mjs", "console.log('source');");
  await manage(["install", "--project", file("app")]);
  assert.equal(await run("show", { file: app, alias: "live" }), "source");
  const { code, doc } = edition(5, "direct");
  const direct = await put("direct/jr.yaml", doc);
  await put("direct/5.0.0/main.mjs", code);
  await manage(["use", direct]);
  requests();
  await manage(["use", manifest]);
  requests(manifest, artifact);
  assert.equal(await run("direct"), "5");
  assert.equal(await run("stamp"), "4");
});
