// node workflows/sources.ts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";

const cli = join(import.meta.dirname, "../src/cli.ts");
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

function fixture(t: TestContext) {
  const dir = mkdtempDisposableSync(join(tmpdir(), "jr sources-"));
  t.after(() => dir.remove());
  const at = (path: string) => join(dir.path, path);
  const read = (path: string) => readFileSync(at(path), "utf8");
  function put(path: string, data: unknown) {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), typeof data === "string" ? data : JSON.stringify(data));
  }
  put("app/jr.yaml", {});
  const env = {
    JR_HOME: at("home"), HOME: dir.path, USERPROFILE: dir.path, TEMP: dir.path, TMP: dir.path, TMPDIR: dir.path,
    SystemRoot: process.env.SystemRoot,
  };
  function jr(args: string[], { error, requests = [] }: { error?: RegExp; requests?: string[] } = {}) {
    put("app/requests", "");
    const global = !args[0].includes(".");
    const result = spawnSync(process.execPath, ["--import", import.meta.url, cli, ...args], {
      cwd: at("app"), env: { ...env, JR_INVOKED_AS: global ? "global-jr" : "jr" }, encoding: "utf8", windowsHide: true, timeout: 30_000,
    });
    if (result.error) throw result.error;
    const context = "jr " + args.join(" ") + "\n" + result.stderr;
    const seen = read("app/requests").split("\n").filter(Boolean);
    assert.deepEqual(new Set(seen), new Set(requests.map(url => "GET " + url)), context);
    assert.equal(result.status, error ? 1 : 0, context);
    if (error) assert.match(result.stderr, error, context);
    return result.stdout.trim();
  }
  function publish(path: string, n: number, fault?: "name" | "digest") {
    const { code, doc } = edition(n, fault === "name" ? "other" : "stamp");
    const base = "home/" + path + "/stamp/";
    put(base + doc.version + "/main.mjs", fault === "digest" ? "changed" : code);
    put(base + "jr.yaml", doc);
  }
  const configure = (...sources: (typeof first | typeof remote)[]) => put("home/sources.yaml", { sources });
  return { at, read, put, jr, publish, configure };
}

if (!import.meta.main) {
  // CLI 通过 --import 预加载本文件。请求先记到子进程之外，失败被捕获也不能掩盖越界访问。
  globalThis.fetch = async (input, init) => {
    const { method, url } = new Request(input, init);
    appendFileSync("requests", method + " " + url + "\n");
    const { doc, code } = edition(4);
    if (url === index) return Response.json({ plugins: { stamp: "r7/jr.yaml", absolute: manifest } });
    if (url === manifest) return Response.json(doc);
    if (url === artifact) return new Response(code);
    if (url === blocked) return Response.json({ ...doc, plugins: { child: { project: "helper", source: "team" } } });
    throw new Error("未声明的请求：" + url);
  };
} else {
  await test("默认源中 local 优先于 official，下载后显式启用并链接命令", t => {
    const { at, jr, publish } = fixture(t);
    publish("sources/local", 1);
    publish("sources/official", 9);
    jr(["install", "stamp"]);
    assert(!existsSync(at("home/jr.lock")));
    jr(["use", "stamp"]);
    jr(["link", "stamp"]);
    assert(existsSync(at(process.platform === "win32" ? "home/bin/stamp.cmd" : "home/bin/stamp")));
    assert.equal(jr(["stamp"]), "1");

    // 显式从另一来源下载不切换运行版本。启用时应按指定源选版。
    jr(["install", "stamp@9.0.0", "--source", "official"]);
    assert.equal(jr(["stamp"]), "1");
    jr(["use", "stamp@9.0.0", "--source", "official"]);
    assert.equal(jr(["stamp"]), "9");
  });

  await test("跳过未收录的目录，按首个命中安装；重排后重装保版、更新沿用该源", t => {
    const { jr, publish, configure } = fixture(t);
    publish(first.path, 1);
    publish(second.path, 9);
    configure({ name: "empty", path: "feeds/empty" }, first, second, remote);
    jr(["use", "stamp"]);
    assert.equal(jr(["stamp"]), "1");
    publish(first.path, 2);
    configure(second, remote, first);
    jr(["install"]);
    assert.equal(jr(["stamp"]), "1");
    jr(["update", "stamp", "--latest"]);
    assert.equal(jr(["stamp"]), "2");
  });

  await test("指定源只查该源，缺项也不回退", t => {
    const { jr, publish, configure } = fixture(t);
    configure(remote, first, second);
    publish(first.path, 1);
    jr(["install", "stamp", "--source", "backup"], { error: /stamp.*未找到.*backup/ });
    publish(second.path, 9);
    jr(["use", "stamp", "--source", "backup"]);
    assert.equal(jr(["stamp"]), "9");
  });

  await test("首个命中的项目名或摘要不符时停止，不登记后备源的同名项目", t => {
    const { at, jr, publish, configure } = fixture(t);
    configure(first, remote, second);
    publish(second.path, 9);
    publish(first.path, 1, "name");
    jr(["install", "stamp"], { error: /项目名不符.*stamp/ });
    assert(!existsSync(at("home/jr.lock")));
    publish(first.path, 1, "digest");
    jr(["install", "stamp"], { error: /main\.mjs.*摘要不符/ });
    assert(!existsSync(at("home/jr.lock")));
  });

  await test("项目锁按别名保留逻辑源，空缓存异地补件，更新失败保留可运行的旧版", t => {
    const origin = fixture(t);
    origin.configure(first, second);
    origin.publish(first.path, 1);
    origin.publish(second.path, 9);
    const app = "plugins: {marker: {project: stamp}, alt: {project: stamp, source: backup}}";
    origin.put("app/jr.yaml", app);
    origin.jr(["install", "--project", "."]);
    const saved = origin.read("app/jr.lock");
    assert(!saved.includes(basename(origin.at("."))), "项目锁含本机临时路径");

    // 只带走项目清单和锁；第二台机器上原来排第一的源已换目录、换顺序并发布了新版。
    const { at, put, read, jr, publish, configure } = fixture(t);
    put("app/jr.yaml", app);
    put("app/jr.lock", saved);
    const moved = { name: "team", path: "feeds/moved" };
    configure(second, moved);
    publish(second.path, 9);
    publish(moved.path, 1);
    publish(moved.path, 2);
    jr(["install", "--project", "."]);
    assert.equal(jr(["marker.stamp"]), "1");
    // 两个源都已有新版；更新 marker 不能顺带刷新 alt。
    publish(second.path, 10);
    jr(["update", "--project", ".", "marker"]);
    assert.equal(jr(["marker.stamp"]), "2");
    assert.equal(jr(["alt.stamp"]), "9");
    const updated = read("app/jr.lock");
    assert(!updated.includes(basename(at("."))), "更新后项目锁含本机临时路径");
    publish(moved.path, 3, "digest");
    jr(["update", "--project", ".", "marker"], { error: /main\.mjs.*摘要不符/ });
    assert.equal(read("app/jr.lock"), updated);
    assert.equal(jr(["marker.stamp"]), "2");
  });

  await test("迁移目录源后保留受管链接的归属，同版换件仍须拒绝", t => {
    const { at, configure, jr, put, publish, read } = fixture(t);
    configure(first);
    publish(first.path, 1);
    jr(["use", "stamp"]);
    jr(["link", "stamp"]);
    const launcher = at(process.platform === "win32" ? "home/bin/stamp.cmd" : "home/bin/stamp");
    assert(existsSync(launcher));
    const moved = { ...first, path: "feeds/relocated" };
    configure(moved);
    publish(moved.path, 1);
    jr(["install"]);
    assert(!read("home/jr.lock").includes("relocated"), "锁保留逻辑来源");
    const { doc } = edition(1);
    const changed = "console.log(2);";
    doc.artifacts.default["main.mjs"].sha256 = hash("sha256", changed);
    put("home/" + moved.path + "/stamp/jr.yaml", doc);
    put("home/" + moved.path + "/stamp/1.0.0/main.mjs", changed);
    jr(["update", "stamp"], { error: /同版发行内容摘要不符/ });
    assert.equal(jr(["stamp"]), "1");
    jr(["remove", "stamp"]);
    assert(!existsSync(launcher));
  });

  await test("只请求固定索引和命中条目指向的发行清单、制品", t => {
    const { jr, configure } = fixture(t);
    configure(remote);
    jr(["install", "unlisted"], { error: /unlisted.*未找到.*mirror/, requests: [index] });
    jr(["install", "absolute"], { error: /索引.*相对/, requests: [index] });
    jr(["use", "stamp"], { requests: [index, manifest, artifact] });
    assert.equal(jr(["stamp"]), "4");
  });

  await test("远端发行清单不能按名引用本机依赖", t => {
    const { put, jr, configure } = fixture(t);
    configure(first);
    const { code, doc } = edition(1, "helper");
    put("home/feeds/one/helper/jr.yaml", doc);
    put("home/feeds/one/helper/1.0.0/main.mjs", code);
    jr(["install", blocked], { error: /按名称引用.*本地使用方|发行依赖需要清单地址/, requests: [blocked] });
  });

  await test("本地源码依赖与直装路径、HTTPS 清单共存，均不经过源索引", t => {
    const { jr, put, configure } = fixture(t);
    configure(remote);
    put("app/jr.yaml", "plugins: {live: ../author/jr.yaml}");
    put("author/jr.yaml", "exports: {cli: {show: ./show.mjs}}");
    put("author/show.mjs", "console.log('source');");
    jr(["install", "--project", "."]);
    assert.equal(jr(["live.show"]), "source");
    const { code, doc } = edition(5, "direct");
    put("direct/jr.yaml", doc);
    put("direct/5.0.0/main.mjs", code);
    jr(["use", "../direct/jr.yaml"]);
    jr(["use", manifest], { requests: [manifest, artifact] });
    assert.equal(jr(["direct"]), "5");
    assert.equal(jr(["stamp"]), "4");
  });
}
