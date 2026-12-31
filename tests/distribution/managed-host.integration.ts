// node tests/distribution/managed-host.integration.ts <已恢复依赖的空白受管部署> <受信测试包目录>
// just-run-<版本>.tgz：0.2.0、0.2.7、0.2.8、0.3.0、0.4.0。PATH 需 pnpm 11.9.0。
// pnpm_config_store_dir 和 pnpm_config_cache_dir 指向预热的可写离线副本。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, cp, mkdir, mkdtempDisposable, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { object, text } from "../../plugins/contracts/values.ts";

const [deployment, packages, ...extra] = process.argv.slice(2);
assert(deployment && packages && !extra.length, "请指定已恢复依赖的空白受管部署目录和五份受信测试包所在目录");
const store = process.env.pnpm_config_store_dir ?? process.env.PNPM_CONFIG_STORE_DIR;
const cache = process.env.pnpm_config_cache_dir ?? process.env.PNPM_CONFIG_CACHE_DIR;
assert(store && cache, "请用 pnpm_config_store_dir 和 pnpm_config_cache_dir 指定预热的离线存储和元数据缓存副本");
const entries = await readdir(deployment);
assert(entries.includes("node_modules") && !["hosts", "catalog.json", "default.json"].some(name => entries.includes(name)),
  "请提供已恢复依赖、尚未准备或发布安装的受管部署");
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-managed-"));
const root = await realpath(lab.path);
const at = (path: string) => join(root, path);
const dir = at("deploy");
const bin = (name: string) => join(dir, "bin", name);
const windows = process.platform === "win32";
const system = windows ? join(process.env.SystemRoot!, "System32") : "/usr/bin:/bin";
const user = at("user");
const env = {
  PATH: [at("traps"), dirname(process.execPath), system].join(delimiter), SystemRoot: process.env.SystemRoot,
  HOME: user, USERPROFILE: user, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  JR_HOME: at("empty"), TMPDIR: root, TMP: root, TEMP: root, COREPACK_ENABLE_NETWORK: "0", pnpm_config_offline: "true",
};
const offline = {
  ...env, PATH: (process.env.PATH ?? "").split(delimiter).filter(isAbsolute).join(delimiter),
  COREPACK_ENABLE_AUTO_PIN: "0", COREPACK_ENABLE_PROJECT_SPEC: "0", pnpm_config_ignore_scripts: "true",
  pnpm_config_ignore_pnpmfile: "true", pnpm_config_update_notifier: "false", pnpm_config_pm_on_fail: "ignore",
  pnpm_config_runtime_on_fail: "error", pnpm_config_store_dir: resolve(store), pnpm_config_cache_dir: resolve(cache),
};
await mkdir(user);
await mkdir(env.JR_HOME);
await mkdir(at("packs"));
await cp(await realpath(deployment), dir, { recursive: true, verbatimSymlinks: true });

function execute(cwd: string, file: string, args: string[], environment = env, code = 0) {
  const { error, status, stdout, stderr } = spawnSync(file, args, {
    cwd, env: environment, encoding: "utf8", timeout: 90_000, windowsHide: true,
  });
  if (error) throw error;
  assert.equal(status, code, [cwd, file, ...args].join(" ") + "\n" + stdout + stderr);
  if (code) assert.equal(stdout, "");
  return code ? stderr : stdout;
}

function invoke(cwd: string, entry: string, args: string[], environment = env) {
  const output = execute(cwd, process.execPath, [entry, ...args], environment);
  const value: unknown = JSON.parse(output);
  assert(object(value), entry + " 应输出 JSON 对象");
  return value;
}
const admin = (...args: string[]) => invoke(root, bin("jr-admin"), args);
const read = (path: string) => readFile(path, "utf8");
const catalog = join(dir, "catalog.json");
const pointer = join(dir, "default.json");
assert.partialDeepStrictEqual(admin("status"), { dir, hosts: [], errors: [] });

async function prepare(version: string) {
  const name = "just-run-" + version + ".tgz";
  const archive = at("packs/" + name);
  await copyFile(join(packages, name), archive);
  const integrity = "sha512-" + hash("sha512", await readFile(archive), "base64");
  const source = "file:" + archive;
  const result = invoke(root, bin("jr-admin"), [
    "prepare", archive, "--integrity", integrity, "--store", offline.pnpm_config_store_dir, "--cache", offline.pnpm_config_cache_dir,
  ], offline);
  const id = text(result.id, "安装身份");
  const installed = await realpath(join(dir, "hosts", id, "node_modules/just-run"));
  assert(installed.startsWith(dir + sep), "安装指向部署之外：" + installed);
  const bins = { jr: await realpath(join(installed, "bin/jr.js")), "global-jr": await realpath(join(installed, "bin/global-jr.js")) };
  const host = { id, version, source, integrity, bins };
  assert.partialDeepStrictEqual(result, { ...host, root: installed });
  return host;
}
type Host = Awaited<ReturnType<typeof prepare>>;

function preview(...args: string[]) {
  const report = admin(...args);
  assert.partialDeepStrictEqual(report, { action: args[0], changed: true, applied: false });
  const confirm = [...args, "--confirm", text(report.token, "预检凭据")];
  return {
    report,
    apply() {
      assert.partialDeepStrictEqual(admin(...confirm), { applied: true, changed: true });
    },
    reject() {
      const error = execute(root, process.execPath, [bin("jr-admin"), ...confirm], env, 1);
      assert.match(error, /过期|重新预检/);
    },
  };
}

const initial = await prepare("0.4.0");
preview("add", initial.id, "--initial").apply();
const a = await prepare("0.2.0");
const b = await prepare("0.3.0");
const c = await prepare("0.2.7");
for (const host of [a, b, c]) preview("add", host.id).apply();

// 用 call 留在宿主进程中采集 argv[1]；直接导出脚本会观察到脚本自己的入口。
const probe = { call: "./probe.mjs", argv: true };
async function provider(path: string, name: string, shadow = false) {
  await mkdir(path, { recursive: true });
  await writeFile(join(path, "jr.yaml"), JSON.stringify({
    name, exports: { cli: { stamp: probe, ...(shadow && { exec: probe }) } },
  }));
  await writeFile(join(path, "probe.mjs"), `import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
appendFileSync(new URL("./loaded", import.meta.url), "x");
export default ({ args }) => {
  const entry = process.argv[1];
  const pkg = JSON.parse(readFileSync(join(dirname(entry), "../package.json"), "utf8"));
  return { provider: ${JSON.stringify(name)}, entry, version: pkg.version, home: resolve(process.env.JR_HOME), cwd: process.cwd(), args };
};`);
}
const projects = { A: at("ws/A/sub"), B: at("ws/B/sub"), C: at("C/sub"), D: at("D/sub") };
type Project = keyof typeof projects;
const names = ["A", "B", "C", "D"] as const;
for (const name of names) {
  const cwd = projects[name];
  await provider(dirname(cwd), name, name === "A");
  await mkdir(cwd);
}
const manifest = (path: string, specifier: string) => writeFile(at(path + "/package.json"),
  JSON.stringify({ private: true, dependencies: { "just-run": specifier } }));
const local = (host: Host) => "file:../../packs/just-run-" + host.version + ".tgz";
await manifest("ws/A", local(a));
await manifest("ws/B", local(b));
await manifest("C", "0.2.x");
await writeFile(at("ws/package.json"), '{"private":true}');
await writeFile(at("ws/pnpm-workspace.yaml"), "packages: [A, B]\n");
const pnpm = offline.PATH.split(delimiter).flatMap(path => windows
  ? [join(path, "node_modules/pnpm/bin/pnpm.mjs"), join(path, "pnpm.exe")] : [join(path, "pnpm")]).find(existsSync);
assert(pnpm, "请在 PATH 中提供 pnpm 11.9.0");
const runPnpm = (...args: string[]) => pnpm.endsWith(".mjs")
  ? execute(at("ws"), process.execPath, [pnpm, ...args], offline)
  : execute(at("ws"), pnpm, args, offline);
assert.equal(runPnpm("--version").trim(), "11.9.0");
runPnpm("install", "--offline", "--ignore-scripts", "--lockfile-only");
const lock = at("ws/pnpm-lock.yaml");
const original = await read(lock);
assert(original.includes(a.integrity) && original.includes(b.integrity), "共享锁应记录两个原包的摘要");

// 解释和普通分派只给隔离的 PATH；若委托项目 bin 或调用 pnpm，留下可核对的标记。
const trap = at("trapped");
await mkdir(at("traps"));
for (const name of ["jr", "global-jr", "pnpm"]) {
  const file = at("traps/" + name + (windows ? ".cmd" : ""));
  await writeFile(file, windows ? '@echo hit > "%TEMP%\\trapped"\r\n@exit /b 31\r\n'
    : '#!/bin/sh\necho hit > "$TMPDIR/trapped"\nexit 31\n', { mode: 0o755 });
}
const localBins = at("ws/A/node_modules/.bin");
await cp(at("traps"), localBins, { recursive: true });
const homes = [at("fixed"), at("following")];
const links: { file: string; home: string; label: string }[] = [];
const args = ["two words", "--", "-1"];
for (const [i, home] of homes.entries()) {
  const label = i ? "following" : "fixed";
  await provider(join(home, "tool"), label);
  await writeFile(join(home, "jr.yaml"), "plugins: {ink: ./tool/jr.yaml}\n");
  await writeFile(join(home, "jr.lock"), '{"plugins":{}}\n');
  const result = invoke(root, bin(i ? "jr" : "global-jr"), [
    "--jr-home", home, ...(i ? ["--jr-follow"] : []), "link", "stamp",
  ]);
  const file = join(home, "bin", windows ? "stamp.cmd" : "stamp");
  assert.equal(result.file, file);
  links.push({ file, home, label });
}

function checkGlobal(cwd: string, host: Host, home: string, ...options: string[]) {
  const check = invoke(cwd, bin("global-jr"), ["--jr-home", home, ...options, "check"]);
  assert.partialDeepStrictEqual(check, { ok: true, jr: host.version, entry: host.bins["global-jr"] });
}

function runProject(name: Project, host: Host, ...options: string[]) {
  const cwd = projects[name];
  assert.deepEqual(invoke(cwd, bin("jr"), [...options, "stamp", ...args]), {
    provider: name, entry: host.bins.jr, version: host.version, cwd, home: env.JR_HOME, args,
  });
}

function exercise(defaultHost: Host, range: Host) {
  const expected = { A: a, B: b, C: range, D: defaultHost };
  for (const name of names) {
    runProject(name, expected[name]);
    checkGlobal(projects[name], defaultHost, homes[name === "A" || name === "C" ? 0 : 1]);
  }
  // 调用者的 JR_HOME 没有 ink；A 自有可成功的 exec，B 没有。链接必须选回建链的全局提供方。
  for (const { label, home, file } of links) {
    const host = label === "following" ? defaultHost : initial;
    for (const cwd of [projects.A, projects.B]) {
      const output = windows ? execute(cwd, join(system, "cmd.exe"), ["/d", "/c", relative(cwd, file), ...args])
        : execute(cwd, file, args);
      const observed: unknown = JSON.parse(output);
      assert.deepEqual(observed, { provider: label, entry: host.bins["global-jr"], version: host.version, cwd, home, args });
    }
  }
  assert(!existsSync(trap), "分派期间调用了 PATH 或项目中的替身");
}

for (const [name, host, reason] of [
  ["A", a, "locked"], ["B", b, "locked"], ["C", c, "range"], ["D", initial, "default"],
] as const) {
  const cwd = projects[name];
  const explanation = invoke(cwd, bin("jr"), ["--jr-explain", "stamp", ...args]);
  assert.partialDeepStrictEqual(explanation, {
    host, reason, entry: host.bins.jr, call: { cwd, bin: "jr", home: env.JR_HOME }, pointer: { id: initial.id },
  });
  assert(!existsSync(join(cwd, "../loaded")), "解释执行了 " + name + " 的命令");
}
exercise(initial, c);

// 离线 file: 锁没有范围。另用两份原包的真实摘要构造普通版本锁，A 与无锁的 C 声明相同。
// 仅此对照使用合成锁；加入、切换和回退都用 pnpm 生成的共享锁。
const importer = (specifier: string, host: Host) => ({ dependencies: { "just-run": { specifier, version: host.version } } });
await manifest("ws/A", "0.2.x");
await manifest("ws/B", "0.3.x");
await writeFile(lock, JSON.stringify({
  lockfileVersion: "9.0", importers: { A: importer("0.2.x", a), B: importer("0.3.x", b) },
  packages: {
    "just-run@0.2.0": { resolution: { integrity: a.integrity } },
    "just-run@0.3.0": { resolution: { integrity: b.integrity } },
  },
  snapshots: { "just-run@0.2.0": {}, "just-run@0.3.0": {} },
}));
runProject("A", a);
runProject("B", b);
await manifest("ws/A", local(a));
await manifest("ws/B", local(b));

// 只换真实共享锁中 A 的原包摘要。A 不能降级到默认版，B 的锁和全局入口仍可用。
const loaded = at("ws/A/loaded");
const hits = await read(loaded);
assert(hits.length > 0);
await writeFile(lock, original.replace(a.integrity, c.integrity));
for (const options of [["--jr-explain"], []]) {
  const reason = execute(projects.A, process.execPath, [bin("jr"), ...options, "stamp"], env, 1);
  assert.match(reason, /pnpm-lock\.yaml/);
  assert.match(reason, /integrity/);
}
runProject("B", b);
checkGlobal(projects.A, initial, env.JR_HOME);
assert.equal(await read(loaded), hits, "坏锁不能进入项目模块");
assert(!existsSync(trap));
await writeFile(lock, original);
runProject("A", b, "--jr-version", b.version);

const scope = [...names.flatMap(name => ["--project", projects[name]]), ...homes.flatMap(home => ["--home", home])];
const switchArgs = ["switch", b.id, ...scope];
const beforeAdd = await read(catalog);
const defaultBefore = await read(pointer);
const next = await prepare("0.2.8");
await rename(at("packs"), at("retired"));
checkGlobal(projects.A, next, env.JR_HOME, "--jr-try", next.id);
const stale = preview(...switchArgs);
const add = preview("add", next.id, ...scope);
assert.deepEqual(add.report.writes, [catalog]);
assert.partialDeepStrictEqual(add.report.projects, names.map(name => ({
  cwd: projects[name], status: name === "C" ? "changed" : "unchanged",
  ...(name === "C" && { before: { host: c }, after: { host: next } }),
})));
runProject("C", c);
assert.equal(await read(catalog), beforeAdd);
assert.equal(await read(pointer), defaultBefore);
add.apply();
const added = await read(catalog);
assert.notEqual(added, beforeAdd);
stale.reject();
assert.equal(await read(pointer), defaultBefore);
exercise(initial, next);

const protectedFiles = [
  catalog, bin("jr"), bin("global-jr"), bin("jr-admin"), lock, at("ws/pnpm-workspace.yaml"),
  ...links.flatMap(({ home, file }) => [file, join(home, "jr.yaml"), join(home, "jr.lock")]),
  ...names.map(name => join(projects[name], "../jr.yaml")), ...["ws/A", "ws/B", "C"].map(name => at(name + "/package.json")),
];
const snapshot = () => Promise.all(protectedFiles.map(read));
const kept = await snapshot();
const originalStatus = admin("status");
assert(object(originalStatus.pointer));
assert.equal(originalStatus.pointer.id, initial.id);
const revisions = new Set([text(originalStatus.pointer.revision, "初始修订")]);
const change = preview(...switchArgs);
for (const target of [b, initial]) {
  const before = target === b ? initial : b;
  const plan = target === b ? change : preview("rollback", ...scope);
  assert.deepEqual(plan.report.writes, [pointer]);
  assert.partialDeepStrictEqual(plan.report.projects, names.map(name => ({
    cwd: projects[name], status: name === "D" ? "changed" : "unchanged",
    ...(name === "D" && { before: { host: before }, after: { host: target } }),
  })));
  assert.partialDeepStrictEqual(plan.report.homes, links.map(({ home, file, label }) => ({
    home, before: { entry: before.bins["global-jr"] }, after: { entry: target.bins["global-jr"] },
    links: [{ file, status: label }],
  })));
  assert.deepEqual(await snapshot(), kept, "预览不应改写集合、入口、声明、锁或链接");
  plan.apply();
  const status = admin("status");
  assert.partialDeepStrictEqual(status, {
    revision: originalStatus.revision, pointer: { id: target.id, previous: before.id }, errors: [],
  });
  assert(object(status.pointer));
  const revision = text(status.pointer.revision, "默认修订");
  assert(!revisions.has(revision), "切换和回退都需要新修订");
  revisions.add(revision);
  exercise(target, next);
  assert.deepEqual(await snapshot(), kept, "只换默认时集合、入口、声明、锁和链接应保留原文");
}
const restored = await read(pointer);
change.reject();
assert.equal(await read(pointer), restored);
assert.equal(await read(catalog), added);

// 通过受管入口更换 Home 中的 JR 发行源；绑定版本改变，分派它的默认宿主仍是 initial。
const feed = (version: string) => at("release-" + version + ".yaml");
for (const version of [initial.version, b.version]) {
  const file = version + ".mjs";
  const script = 'console.log(JSON.stringify({jr:"' + version + '"}));';
  await writeFile(at(file), script);
  await writeFile(feed(version), JSON.stringify({
    name: "just-run", version, exports: { cli: { jr: file, "global-jr": file } },
    artifacts: { default: { [file]: { url: "./" + file, sha256: hash("sha256", script) } } },
  }));
}
const globalJr = (...args: string[]) => invoke(root, bin("global-jr"), args);
const switchSource = (...args: string[]) => globalJr("switch-source", "just-run", ...args);
globalJr("use", feed(initial.version));
const prepared = switchSource("--prepare", feed(b.version));
let selection = ["--candidate", text(prepared.candidate, "候选清单")];
for (const version of [b.version, initial.version]) {
  const review = switchSource(...selection);
  const applied = switchSource(...selection, "--confirm", text(review.token, "换源确认值"));
  assert.equal(applied.applied, true);
  assert.partialDeepStrictEqual(globalJr("deps", "just-run"), { source: feed(version), version });
  assert.equal(await read(pointer), restored);
  checkGlobal(root, initial, env.JR_HOME);
  selection = ["--rollback", text(applied.rollback, "切回凭据")];
}
console.log("受管部署：双入口、A–D 选版、坏锁绕行、固定与跟随链接、候选加入、过期确认、默认切换与回退、全局换源与切回通过。");
