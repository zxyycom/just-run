import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { readFile, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { Call, Host, State } from "../../plugins/launcher/managed/model.ts";
import { dispatch } from "../../plugins/launcher/managed/dispatch.ts";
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
  const integrity = "sha512-" + hash("sha512", version, "base64");
  const root = await realpath(w.path);
  const source = "file:" + join(root, origin + ".tgz");
  const { id } = await installation(join(root, temp), source, integrity);
  const directory = join(root, "hosts", id);
  await rename(w.file(temp), directory);
  return installation(directory, source, integrity);
}

test("共享锁按成员、来源与摘要选版，无要求的嵌套项目不借外层声明", async t => {
  const w = await projectWorkspace(t);
  const { put, file, home } = w;
  const a = await install(w, "0.2.0");
  const b = await install(w, "0.2.7", "b");
  // 默认版也满足 A 的范围，与 B 同版本、同摘要，唯独来源不同。
  const other = await install(w, b.version, "other");
  const hosts = state(other, [other, a, b]);
  const dir = await realpath(w.path);
  const select = createSelector(dir);
  await put("ws/pnpm-workspace.yaml", "packages: ['apps/*']\n");
  await put("ws/jr.yaml", {});
  const archive = "file:../b.tgz";
  const local = "file:../../../b.tgz";
  const key = "just-run@" + archive;
  const lock = {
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
  };
  await put("ws/pnpm-lock.yaml", lock);
  await put("ws/apps/a/jr.yaml", "invalid: [");
  await put("ws/apps/a/package.json", declaration("0.2.x"));
  await put("ws/apps/a/sub/package.json", declaration("9.x"));
  await put("ws/apps/b/jr.yaml", {});
  await put("ws/apps/b/package.json", { devDependencies: { "just-run": local } });
  await put("ws/apps/a/nested/jr.yaml", {});
  await put("ws/apps/a/nested/pnpm-lock.yaml", "invalid: [");
  const call: Call = { bin: "jr", cwd: file("ws/apps/b"), home };
  assert.equal((await select(hosts, { ...call, cwd: file("ws/apps/a/sub") })).entry, a.bins.jr);
  assert.equal((await select(hosts, { ...call, cwd: file("ws/apps/a/nested") })).entry, other.bins.jr);
  assert.equal((await select(hosts, call)).entry, b.bins.jr);
  await assert.rejects(select(state(other, [other]), call), /pnpm-lock.*来源/);
  lock.packages[key].resolution.integrity = a.integrity;
  await put("ws/pnpm-lock.yaml", lock);
  await assert.rejects(createSelector(dir)(hosts, call), /pnpm-lock.*integrity/);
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
  assert.equal((await createSelector(dir)(ambiguous, { ...call, version: other.id })).entry, other.bins.jr);
  await put("project/global/jr.yaml", {});
  await put("project/global/package.json", "{");
  await symlink(file("project/global"), home, "junction");
  assert.equal((await createSelector(dir)(hosts, { ...call, cwd: file("project/global") })).host.id, lower.id);
});

test("非法前缀在查找部署和交接参数前拒绝", async t => {
  const { path } = await projectWorkspace(t);
  const id = "a".repeat(64);
  await assert.rejects(dispatch(path, "jr", ["--jr-follow", "remove", "tool"]), /--jr-follow.*link/);
  await assert.rejects(dispatch(path, "jr", ["--jr-managed-link", "fake", "link", "tool"]), /不支持.*--jr-managed-link/);
  await assert.rejects(dispatch(path, "jr", ["--jr-try", id, "--jr-version", id]), /互斥/);
  await assert.rejects(dispatch(path, "jr", ["--jr-home", "--jr-explain"]), /--jr-home.*参数/);
  assert.deepEqual(await readdir(path), []);
});

test("解释和失败不加载目标；实际 bin 接收标准流、业务参数和仅本次的链接授权", async t => {
  const w = await projectWorkspace(t);
  const { put, path, file, home } = w;
  const a = await install(w, "0.2.0");
  const b = await install(w, "0.3.0");
  const trial = await install(w, "0.2.8");
  await put("hosts/" + trial.id + "/host.tgz", trial.version);
  await put("hosts/" + trial.id + "/host.json", trial);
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
  assert.partialDeepStrictEqual(JSON.parse(explain.stdout), {
    entry: a.bins.jr, pointer: { id: b.id }, defaultVersion: b.version,
    reason: "range", evidence: { requirement: { specifier: "0.2.x" } },
  });
  assert.deepEqual(await snapshot(path), before);
  const automatic = run("jr", ...params, ...business);
  const context = { input: "input", cwd: await realpath(file("project")), home: join(await realpath(path), "other home") };
  assert.equal(automatic.status, 23, automatic.stderr);
  assert.equal(automatic.stderr, "diagnostic");
  assert.deepEqual(JSON.parse(automatic.stdout), { ...context, entry: a.bins.jr, args: business });
  assert.equal(await readFile(marker, "utf8"), "x");

  await put("project/pnpm-lock.yaml", "bad: [");
  const broken = await snapshot(path);
  const failed = run("jr", ...params, ...business);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /pnpm-lock/);
  assert.deepEqual(await snapshot(path), broken);
  const candidate = run("jr", "--jr-try", trial.id, ...params, "run");
  assert.equal(candidate.status, 23, candidate.stderr);
  assert.deepEqual(JSON.parse(candidate.stdout), { ...context, entry: trial.bins.jr, args: ["run"] });
  assert.deepEqual(JSON.parse(await readFile(file("catalog.json"), "utf8")), catalog);
  assert.deepEqual(JSON.parse(await readFile(file("default.json"), "utf8")), pointer);
  if (process.platform !== "win32") assert.equal(run("global-jr", "interrupt").signal, "SIGINT");
  const fixed = run("global-jr", ...params, "link", "tool");
  assert.equal(fixed.status, 23, fixed.stderr);
  assert.deepEqual(JSON.parse(fixed.stdout), { ...context, entry: b.bins["global-jr"], args: ["link", "tool"] });
  const follow = run("global-jr", "--jr-version", a.id, "--jr-follow", ...params, "link", "tool");
  assert.equal(follow.status, 23, follow.stderr);
  assert.deepEqual(JSON.parse(follow.stdout), {
    ...context, entry: a.bins["global-jr"],
    args: ["--jr-managed-link", join(await realpath(path), "bin/global-jr"), "link", "tool"],
  });
  const loaded = await readFile(marker);
  await writeFile(b.bins.jr, "throw Error('unexpected import')");
  const tampered = run("global-jr", ...params, "check");
  assert.equal(tampered.status, 1);
  assert.match(tampered.stderr, /摘要/);
  assert.deepEqual(await readFile(marker), loaded);
});
