import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, readFile, readdir, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { prepare } from "../../plugins/launcher/managed/prepare.ts";
import { candidate, verifyHost } from "../../plugins/launcher/managed/verify.ts";
import { pnpmVersion } from "../../plugins/pnpm/pnpm.ts";
import { projectWorkspace } from "../support/workspace.ts";

const digest = (bytes: Buffer | string) => "sha512-" + hash("sha512", bytes, "base64");

// 归档和自检是真实进程。替身只提供锁和安装副本，可在二者之间单独改坏未被自检调用的入口。
async function lab(t: TestContext) {
  const { file, put, cleanup, home } = await projectWorkspace(t);
  const windows = process.platform === "win32";
  const pkg = { name: "just-run", version: "0.2.8", type: "module", engines: { node: ">=24" },
    bin: { jr: "bin/jr.js", "global-jr": "bin/global-jr.js" } };
  const archive = file("original.tgz");
  const marker = file("checked");
  const store = file("store");
  const cache = file("cache");
  await put("managed/bin/jr", "stable");
  const dir = await realpath(file("managed"));
  await put("package/package.json", pkg);
  await put("package/jr.yaml", {
    name: pkg.name, version: pkg.version, buildRuntime: {
      jr: { options: { environment: "nearest", node: pkg.engines.node } },
      "global-jr": { options: { environment: "global", node: pkg.engines.node } },
    },
  });
  await put("package/bin/jr.js", "throw Error('仅运行全局自检');");
  await put("package/bin/global-jr.js", `
    import { appendFileSync, existsSync } from "node:fs";
    import { resolve } from "node:path";
    appendFileSync(${JSON.stringify(marker)}, JSON.stringify({ cwd: process.cwd(),
      args: process.argv.slice(2), home: process.env.HOME, jr: process.env.JR_HOME }) + "\\n");
    if (existsSync(${JSON.stringify(file("change"))})) appendFileSync(resolve(import.meta.dirname, "../../../host.tgz"), "changed");
    console.log(JSON.stringify({ ok: true, node: process.versions.node, jr: "0.2.8", entry: process.argv[1] }));
  `);
  const tar = windows ? join(process.env.SystemRoot!, "System32/tar.exe") : "/usr/bin/tar";
  execFileSync(tar, ["-czf", archive, "package"], { cwd: file(""), env: { SystemRoot: process.env.SystemRoot, PATH: "/usr/bin:/bin" } });
  const integrity = digest(await readFile(archive));
  const cli = await put(windows ? "bin/node_modules/pnpm/bin/pnpm.mjs" : "bin/pnpm", `#!/usr/bin/env node
    const fs = process.getBuiltinModule("fs");
    const args = process.argv.slice(2);
    const env = process.env;
    if (env.NODE_OPTIONS || env.NODE_PATH || env.pnpm_config_store_dir !== ${JSON.stringify(store)}
      || env.pnpm_config_cache_dir !== ${JSON.stringify(cache)} || env.pnpm_config_offline !== "true"
      || env.pnpm_config_ignore_scripts !== "true" || env.pnpm_config_ignore_pnpmfile !== "true") process.exit(10);
    if (args.includes("--version")) console.log(${JSON.stringify(pnpmVersion)});
    else if (!args.includes("--ignore-workspace") || !args.includes("--offline")) process.exit(11);
    else if (args.includes("--lockfile-only")) {
      const pin = {specifier: "file:host.tgz", version: "file:host.tgz"};
      fs.writeFileSync("pnpm-lock.yaml", JSON.stringify({
        lockfileVersion: "9.0", importers: { ".": { dependencies: { "just-run": pin } } },
        packages: { "just-run@file:host.tgz": { version: "0.2.8",
          resolution: { integrity: ${JSON.stringify(integrity)}, tarball: pin.specifier } } },
        snapshots: { "just-run@file:host.tgz": {} },
      }));
    } else if (args.includes("--frozen-lockfile") && args.includes("--prod")) {
      fs.cpSync(${JSON.stringify(file("package"))}, "node_modules/just-run", {recursive: true});
    } else process.exit(12);
  `);
  if (!windows) await chmod(cli, 0o755);
  const env = t.mock.property(process, "env", {
    PATH: file("bin"), SystemRoot: process.env.SystemRoot, HOME: file("user"), JR_HOME: home,
    NODE_OPTIONS: "--import=./unexpected.mjs", NODE_PATH: file("external"),
    pnpm_config_store_dir: file("wrong"), pnpm_config_cache_dir: file("wrong"),
  });
  cleanup.defer(() => env.mock.restore());
  return { dir, options: { archive, integrity, store, cache }, file, marker, cli };
}

test("拒绝未授权的同名原包和被换掉的安装入口；仅在两者都通过时隔离自检", async t => {
  const { dir, options, file, marker } = await lab(t);
  await assert.rejects(prepare(dir, { ...options, integrity: digest("other") }), /integrity/);
  await assert.rejects(prepare(dir, { ...options, source: "https://user@host.invalid/jr.tgz" }), /来源/);
  assert(!existsSync(marker));
  assert(!existsSync(join(dir, "hosts")));
  const entry = file("package/bin/jr.js");
  const original = await readFile(entry);
  await writeFile(entry, "console.log('replacement')");
  await assert.rejects(prepare(dir, options), /安装内容/);
  assert(!existsSync(marker));
  assert.deepEqual(await readdir(join(dir, "hosts")), []);
  await writeFile(entry, original);
  const host = await prepare(dir, options);
  assert.equal(host.source, "file:" + options.archive);
  assert.equal(host.version, "0.2.8");
  const report = JSON.parse(await readFile(marker, "utf8"));
  assert.deepEqual(report.args, ["check"]);
  assert.equal(dirname(report.cwd), join(dir, "hosts"));
  assert.equal(dirname(report.home), report.cwd);
  assert.equal(dirname(report.jr), report.cwd);
  assert.notEqual(report.home, report.jr);
  assert(!existsSync(report.cwd));
  assert.deepEqual((await readdir(dir)).sort(), ["bin", "hosts"]);
  assert.equal(await readFile(join(dir, "bin/jr"), "utf8"), "stable");
});

test("自检虽成功却改写了恢复原件时，撤回本次安装，不发布候选", async t => {
  const { dir, options, file, marker } = await lab(t);
  await writeFile(file("change"), "");
  await assert.rejects(prepare(dir, options), /留存原包完整性/);
  assert(existsSync(marker));
  assert.deepEqual(await readdir(join(dir, "hosts")), []);
});

test("复核不启动宿主或 pnpm；原件留存可核对，拒绝证据变化和同内容外链", async t => {
  const { dir, options, file, marker, cli } = await lab(t);
  const host = await prepare(dir, options);
  const base = join(dir, "hosts", host.id);
  await rename(cli, file("disabled"));
  await rename(options.archive, file("moved.tgz"));
  await rename(marker, file("before"));
  assert.deepEqual(await candidate(dir, host.id), host);
  await verifyHost(dir, host);
  await assert.rejects(verifyHost(file("other"), host), /越界/);
  assert.equal(digest(await readFile(join(base, "host.tgz"))), options.integrity);
  await assert.rejects(candidate(dir, "../outside"), /候选身份/);
  await assert.rejects(verifyHost(dir, { ...host, source: "another" }), /身份/);
  await assert.rejects(verifyHost(dir, { ...host, bins: { ...host.bins, jr: join(dir, "bin/jr") } }), /入口/);
  for (const path of [join(base, "pnpm-lock.yaml"), join(host.root, "jr.yaml"), host.bins["global-jr"]]) {
    const bytes = await readFile(path);
    await writeFile(path, Buffer.concat([bytes, Buffer.from("\n")]));
    await assert.rejects(verifyHost(dir, host), /摘要/);
    await writeFile(path, bytes);
  }
  await writeFile(join(base, "host.tgz"), "changed");
  await assert.rejects(candidate(dir, host.id), /原包/);
  await verifyHost(dir, host);
  const bin = dirname(host.bins.jr);
  await rename(bin, file("outside"));
  await symlink(file("outside"), bin, "junction");
  await assert.rejects(verifyHost(dir, host), /普通目录/);
  assert(!existsSync(marker));
});
