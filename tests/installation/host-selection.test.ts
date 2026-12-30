import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import fs from "node:fs/promises";
import { readFile, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import type { Call, Host, State } from "../../plugins/launcher/managed/model.ts";
import { createSelector } from "../../plugins/launcher/managed/select.ts";
import { consumerManifest, installation, workspace } from "../../plugins/launcher/managed/verify.ts";
import { projectWorkspace } from "../support/workspace.ts";

const declaration = (specifier: string) => ({ dependencies: { "just-run": specifier } });

async function snapshot(root: string) {
  const all = await readdir(root, { recursive: true, withFileTypes: true });
  const entries = await Promise.all(all.map(async item => {
    const file = join(item.parentPath, item.name);
    return [file, item.isFile() ? hash("sha256", await readFile(file)) : "directory"];
  }));
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

function state(host: Host, hosts: Host[]): State {
  return { catalog: { hosts, revision: "catalog" }, pointer: { id: host.id, revision: "pointer" } };
}

// 合成两份可观察的 bin，复用各安装的静态核验；不启动包管理器或真实 JR。
async function install(w: Awaited<ReturnType<typeof projectWorkspace>>, version: string, origin = version) {
  const temp = "hosts/stage";
  const pkg = temp + "/node_modules/just-run";
  const bin = { jr: "bin/jr.js", "global-jr": "bin/global-jr.js" };
  await w.put(pkg + "/package.json", { name: "just-run", version, bin, type: "module", engines: { node: ">=24" } });
  await w.put(pkg + "/jr.yaml", { name: "just-run", version });
  for (const entry of Object.values(bin)) {
    await w.put(pkg + "/" + entry, `
      import { appendFileSync, readFileSync } from "node:fs";
      if (process.argv[2] === "interrupt") process.kill(process.pid, "SIGINT");
      appendFileSync(process.env.MARKER, "x");
      console.log(JSON.stringify({ entry: process.argv[1], args: process.argv.slice(2),
        input: readFileSync(0, "utf8"), cwd: process.cwd(), home: process.env.JR_HOME }));
      process.stderr.write("diagnostic");
      process.exitCode = 23;
    `);
  }
  await w.put(temp + "/package.json", consumerManifest);
  await w.put(temp + "/pnpm-workspace.yaml", workspace);
  await w.put(temp + "/pnpm-lock.yaml", "{}");
  await w.put(temp + "/host.tgz", version);
  const integrity = "sha512-" + hash("sha512", version, "base64");
  const root = await realpath(w.path);
  const source = "file:" + join(root, origin + ".tgz");
  const { id } = await installation(join(root, temp), source, integrity);
  const directory = join(root, "hosts", id);
  await rename(w.file(temp), directory);
  const host = await installation(directory, source, integrity);
  await w.put("hosts/" + id + "/host.json", host);
  return host;
}

test("共用工作区锁的两个成员、无锁项目和无直接要求的最近项目分别选版", async t => {
  const w = await projectWorkspace(t);
  const { put, file, home } = w;
  const a = await install(w, "0.2.0");
  const b = await install(w, "0.3.0", "b");
  const c = await install(w, "0.2.7");
  const d = await install(w, "0.4.0");
  const next = await install(w, "0.2.8");
  const old = state(d, [c, d, a, b]);
  const switched = state(b, old.catalog.hosts);
  const added = state(d, [...old.catalog.hosts, next]);
  const dir = await realpath(w.path);
  const select = createSelector(dir);
  await put("ws/pnpm-workspace.yaml", "packages: ['apps/*']\n");
  await put("ws/jr.yaml", {});
  await put("ws/package.json", declaration("0.4.0"));
  const archive = "file:../b.tgz";
  const local = "file:../../../b.tgz";
  const key = "just-run@" + archive;
  await put("ws/pnpm-lock.yaml", {
    lockfileVersion: "9.0",
    importers: {
      "apps/a": { dependencies: { "just-run": { specifier: "0.2.x", version: a.version } } },
      "apps/b": { devDependencies: { "just-run": { specifier: local, version: archive } } },
    },
    packages: {
      "just-run@0.2.0": { resolution: { integrity: a.integrity } },
      [key]: { version: b.version, resolution: { integrity: b.integrity, tarball: archive } },
    },
    snapshots: { "just-run@0.2.0": {}, [key]: {} },
  });
  await put("ws/apps/a/package.json", declaration("0.2.x"));
  await put("ws/apps/b/package.json", { devDependencies: { "just-run": local } });
  await put("c/package.json", declaration("0.2.x"));
  await put("c/d/pnpm-lock.yaml", "invalid: [");
  for (const [dir, before, afterSwitch, afterAdd] of [
    ["ws/apps/a", a, a, a], ["ws/apps/b", b, b, b], ["c", c, c, next], ["c/d", d, b, d],
  ] as const) {
    await put(dir + "/jr.yaml", "invalid: [");
    await put(dir + "/sub/package.json", declaration("9.x"));
    const call: Call = { bin: "jr", cwd: file(dir + "/sub"), home };
    assert.equal((await select(old, call)).entry, before.bins.jr);
    assert.equal((await select(switched, call)).entry, afterSwitch.bins.jr);
    assert.equal((await select(added, call)).entry, afterAdd.bins.jr);
  }
  const wrongSource = await install(w, b.version, "other");
  const call: Call = { bin: "jr", cwd: file("ws/apps/b"), home };
  assert.equal((await select(old, { ...call, bin: "global-jr" })).entry, d.bins["global-jr"]);
  await assert.rejects(select(state(d, [d, wrongSource]), call), /pnpm-lock.*来源/);
  await assert.rejects(select(state(d, [d, { ...b, integrity: a.integrity }]), call), /pnpm-lock.*integrity/);
  assert.equal((await select(state(d, [d, wrongSource, b]), call)).host.id, b.id);
});

test("只对最高匹配消歧，显式身份绕过坏锁和同版歧义，Home 别名不借外层项目", async t => {
  const w = await projectWorkspace(t);
  const { put, file, home } = w;
  const stable = await install(w, "0.2.7");
  const prerelease = await install(w, "0.2.8-rc.1");
  const lower = await install(w, "0.2.0");
  const other = await install(w, "0.2.7", "another");
  const hosts = state(lower, [lower, prerelease, stable]);
  const ambiguous = state(stable, [...hosts.catalog.hosts, other]);
  const call: Call = { bin: "jr", cwd: file("project"), home };
  await put("project/jr.yaml", {});
  await put("project/package.json", declaration("0.2.x"));
  const dir = await realpath(w.path);
  const select = createSelector(dir);
  assert.equal((await select(hosts, call)).host.id, stable.id);
  assert.equal((await select(hosts, { ...call, bin: "global-jr", version: stable.version })).entry, stable.bins["global-jr"]);
  await assert.rejects(select(ambiguous, call), /歧义/);
  await assert.rejects(select(ambiguous, { ...call, version: "0.2.7" }), /歧义/);
  await assert.rejects(select(hosts, { ...call, version: "0.2.x" }), /精确版/);
  await put("project/package.json", declaration("9.x"));
  await assert.rejects(createSelector(dir)(hosts, call), (error: Error) => {
    assert.match(error.message, /9\.x.*没有匹配/);
    for (const host of hosts.catalog.hosts) assert(error.message.includes(host.version));
    return true;
  });
  await put("project/package.json", declaration(">=0.2.0 <0.2.8-rc.2"));
  assert.equal((await createSelector(dir)(ambiguous, call)).host.id, prerelease.id);
  await put("project/pnpm-lock.yaml", "broken: [");
  await assert.rejects(createSelector(dir)(hosts, call), /pnpm-lock/);
  assert.equal((await createSelector(dir)(ambiguous, { ...call, version: other.id })).entry, other.bins.jr);
  await put("project/global/jr.yaml", {});
  await put("project/global/package.json", "{");
  await symlink(file("project/global"), home, "junction");
  assert.equal((await createSelector(dir)(hosts, { ...call, cwd: file("project/global") })).host.id, lower.id);
});

test("另一挂载路径命中 Home 时忽略其项目要求，设备不同则仍按项目选版", async t => {
  const w = await projectWorkspace(t);
  const first = await install(w, "0.2.0");
  const second = await install(w, "0.3.0");
  const hosts = state(first, [first, second]);
  await w.put("mount/jr.yaml", {});
  await w.put("mount/package.json", declaration("0.3.x"));
  await w.put("home/jr.yaml", {});
  const cwd = await realpath(w.file("mount"));
  const call: Call = { bin: "jr", cwd, home: w.home };
  const select = createSelector(await realpath(w.path));
  const lookup = fs.stat;
  let sameDevice = true;
  const stub = t.mock.method(fs, "stat", async (...[dir, options]: Parameters<typeof lookup>) => {
    if (dir !== cwd) return lookup(dir, options);
    const info = await lookup(w.home, options);
    if (!sameDevice) info.dev = typeof info.dev === "bigint" ? info.dev + 1n : info.dev + 1;
    return info;
  });
  w.cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  assert.equal((await select(hosts, call)).host.id, first.id);
  sameDevice = false;
  assert.equal((await select(hosts, call)).host.id, second.id);
});

test("解释和失败不加载目标；实际 bin 接收标准流、业务参数和仅本次的链接授权", async t => {
  const w = await projectWorkspace(t);
  const { put, path, file, home } = w;
  const a = await install(w, "0.2.0");
  const b = await install(w, "0.3.0");
  const trial = await install(w, "0.2.8");
  const { catalog, pointer } = state(b, [a, b]);
  await put("catalog.json", catalog);
  await put("default.json", pointer);
  await put("project/jr.yaml", "invalid: [");
  await put("project/package.json", declaration("0.2.x"));
  const entry = new URL("../../plugins/launcher/managed/dispatch.ts", import.meta.url).href;
  const main = await put("call.mjs", `
    import { dispatch } from ${JSON.stringify(entry)};
    await dispatch(import.meta.dirname, process.argv[2], process.argv.slice(3));
  `);
  const marker = file("loaded");
  const run = (...args: string[]) => spawnSync(process.execPath, [main, ...args], {
    cwd: path, timeout: 10000, input: "input", encoding: "utf8",
    env: { HOME: path, USERPROFILE: path, SystemRoot: process.env.SystemRoot, JR_HOME: home, MARKER: marker,
      PATH: file("missing"), JR_INVOKED_AS: "wrong", JR_FOLLOW: "true" },
  });
  const params = ["--jr-cwd", "project", "--jr-home", "other home"];
  const business = ["exec", "--in", "a b", "--version", "2", "--global", "--", "--jr-explain", ""];
  const before = await snapshot(path);
  const explain = run("jr", "--jr-explain", ...params, ...business);
  assert.equal(explain.status, 0, explain.stderr);
  const expected = JSON.parse(explain.stdout);
  assert.equal(expected.entry, a.bins.jr);
  assert.equal(expected.pointer.id, b.id);
  assert.equal(expected.defaultVersion, b.version);
  assert.equal(expected.evidence.requirement.specifier, "0.2.x");
  const preview = run("jr", "--jr-try", trial.id, "--jr-explain", ...params);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).entry, trial.bins.jr);
  for (const [args, reason] of [
    [["--jr-follow", "remove", "tool"], /--jr-follow.*link/],
    [["--jr-managed-link", "fake", "link", "tool"], /不支持.*--jr-managed-link/],
    [["--jr-try", a.id, "--jr-version", a.id], /互斥/],
    [["--jr-home", "--jr-explain"], /--jr-home.*参数/],
  ] as const) {
    const rejected = run("jr", ...args);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, reason);
  }
  assert.deepEqual(await snapshot(path), before);
  const automatic = run("jr", ...params, ...business);
  assert.equal(automatic.status, 23, automatic.stderr);
  assert.equal(JSON.parse(automatic.stdout).entry, a.bins.jr);
  await put("project/pnpm-lock.yaml", "bad: [");
  const broken = await snapshot(path);
  const failed = run("jr", ...params, ...business);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /pnpm-lock/);
  assert.deepEqual(await snapshot(path), broken);
  const explicit = run("jr", "--jr-version", b.id, ...params, ...business);
  assert.equal(explicit.status, 23, explicit.stderr);
  assert.equal(explicit.stderr, "diagnostic");
  assert.deepEqual(JSON.parse(explicit.stdout), {
    entry: b.bins.jr, args: business, input: "input", cwd: await realpath(file("project")), home: join(await realpath(path), "other home"),
  });
  assert.equal(await readFile(marker, "utf8"), "xx");
  const candidate = run("jr", "--jr-try", trial.id, ...params, "run");
  assert.equal(candidate.status, 23, candidate.stderr);
  assert.equal(JSON.parse(candidate.stdout).entry, trial.bins.jr);
  assert.deepEqual(JSON.parse(await readFile(file("catalog.json"), "utf8")), catalog);
  assert.deepEqual(JSON.parse(await readFile(file("default.json"), "utf8")), pointer);
  if (process.platform !== "win32") assert.equal(run("global-jr", "interrupt").signal, "SIGINT");
  const fixed = run("global-jr", ...params, "link", "tool");
  assert.equal(fixed.status, 23, fixed.stderr);
  assert.equal(JSON.parse(fixed.stdout).entry, b.bins["global-jr"]);
  assert.deepEqual(JSON.parse(fixed.stdout).args, ["link", "tool"]);
  const follow = run("global-jr", "--jr-follow", "link", "tool");
  assert.equal(follow.status, 23, follow.stderr);
  assert.deepEqual(JSON.parse(follow.stdout).args, ["--jr-managed-link", join(await realpath(path), "bin/global-jr"), "link", "tool"]);
  await writeFile(b.bins.jr, "throw Error('unexpected import')");
  const tampered = run("global-jr", ...params, "check");
  assert.equal(tampered.status, 1);
  assert.match(tampered.stderr, /摘要/);
  assert.equal(await readFile(marker, "utf8"), "xxxxx");
});
