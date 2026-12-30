import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import fs, { readFile, readdir, rename, stat, symlink, writeFile } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { globalPins } from "../../plugins/sources/cache.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

// 根项目不依赖 Install，从插件自身解析其公开入口。
const fromInstall = createRequire(new URL("../../plugins/install/package.json", import.meta.url));
const { manageDependencies }: typeof import("../../plugins/install/install.ts") =
  await import(pathToFileURL(fromInstall.resolve("@just-run/install")).href);
const windows = process.platform === "win32";
const stamp = { target: "stamp" };
const marker = { target: "marker" };
const extra = { target: "extra" };
const tool = { name: "marker", exports: { cli: { stamp: "main.mjs" } } };
const commandFile = (home: string, name: string) => join(home, "bin", name + (windows ? ".cmd" : ""));
type Workspace = Awaited<ReturnType<typeof projectWorkspace>>;

async function release(put: Workspace["put"], revision = 1) {
  const code = "console.log(" + revision + ");";
  await put("feed/main.mjs", code);
  return put("feed/jr.yaml", {
    name: "extra", version: revision + ".0.0", exports: { cli: { extra: "main.mjs" } },
    artifacts: { default: { "main.mjs": { url: "./main.mjs", sha256: hash("sha256", code) } } },
  });
}

async function sourceTool(t: TestContext) {
  const workspace = await projectWorkspace(t);
  const { home, put } = workspace;
  await put("tool/jr.yaml", tool);
  await put("tool/main.mjs", 'console.log("ok global stamp");');
  const manifest = await put("home/jr.yaml", { plugins: { marker: "../tool/jr.yaml" } });
  const link = commandFile(home, stamp.target);
  const launcherEntry = await put("tool/host.mjs", "import " + JSON.stringify(pathToFileURL(sourceLauncher).href) + ";");
  const create = () => manageDependencies("link", stamp, { launcherEntry });
  return { ...workspace, manifest, link, launcherEntry, create };
}

async function linked(t: TestContext) {
  const workspace = await sourceTool(t);
  await workspace.create();
  return { ...workspace, body: await readFile(workspace.link) };
}

test("路径和选项对象均不能把项目操作指向全局清单或目录别名", async t => {
  const { file, home, put, manifest, link, body } = await linked(t);
  const original = await readFile(manifest);
  const files = (await readdir(home, { recursive: true })).sort();
  await symlink(home, file("alias"), windows ? "junction" : "dir");
  await put("other/jr.yaml", { name: "other" });
  const input = {
    install: {}, add: { target: file("other") }, use: { target: await release(put) }, update: marker, remove: marker,
  };
  // 两种参数形式共用目标检查；用 remove 单独对照传参形式和目录别名。
  for (const command of ["install", "add", "use", "update", "remove"] as const) {
    await assert.rejects(manageDependencies(command, input[command], manifest), /全局.*省略.*consumerManifest/, command);
  }
  for (const consumerManifest of [manifest, file("alias/jr.yaml")]) {
    await assert.rejects(manageDependencies("remove", marker, { consumerManifest }), /全局.*省略.*consumerManifest/);
  }
  const buildAuthor = t.mock.fn(async () => { throw new Error("误启动构建"); });
  await assert.rejects(manageDependencies("install", input.add, { consumerManifest: manifest, buildAuthor }), /全局/);
  assert.equal(buildAuthor.mock.callCount(), 0);
  assert.deepEqual((await readdir(home, { recursive: true })).sort(), files);
  assert.deepEqual(await readFile(manifest), original);
  assert.deepEqual(await readFile(link), body);
});

test("全局目录尚不存在时按已有祖先识别别名，独立项目仍可接入和移除同名源码", async t => {
  const { path, file, home, put } = await projectWorkspace(t);
  await put("tool/jr.yaml", tool);
  await put("tool/main.mjs", "console.log(1);");
  await symlink(path, file("alias"), windows ? "junction" : "dir");
  const add = { target: file("tool") };
  await assert.rejects(manageDependencies("add", add, file("alias/home/jr.yaml")), /全局/);
  assert(!existsSync(home));
  await manageDependencies("add", add);
  const original = await readFile(file("home/jr.yaml"));
  const consumerManifest = await put("home-app/jr.yaml", "plugins: {}\n");
  await manageDependencies("add", add, { consumerManifest });
  assert.equal(parse(await readFile(consumerManifest, "utf8")).plugins.marker, "../tool/jr.yaml");
  await manageDependencies("remove", marker, consumerManifest);
  assert.deepEqual(parse(await readFile(consumerManifest, "utf8")).plugins, {});
  assert.deepEqual(await readFile(file("home/jr.yaml")), original);
});

test("模拟不同挂载路径：已有祖先的设备、inode 和待建路径须同时相同才冲突", async t => {
  const { path, file, home, put, cleanup } = await projectWorkspace(t);
  await put("tool/jr.yaml", tool);
  await put("tool/main.mjs", "console.log(1);");
  await fs.mkdir(file("mount"));
  const mount = await fs.realpath(file("mount"));
  const root = await fs.realpath(path);
  assert.notEqual(mount, root);
  // 只模拟挂载点的 stat，保留两个不同的 realpath 和真实的缺失路径。
  const lookup = fs.stat;
  let otherDevice = false;
  const stub = t.mock.method(fs, "stat", async (...[dir, options]: Parameters<typeof lookup>) => {
    if (dir !== mount) return lookup(dir, options);
    const info = await lookup(root, options);
    if (otherDevice) info.dev = typeof info.dev === "bigint" ? info.dev + 1n : info.dev + 1;
    return info;
  });
  cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  const add = (dir: string) => manageDependencies("add", { target: file("tool") }, join(mount, dir, "jr.yaml"));
  await assert.rejects(add("home"), /全局.*consumerManifest/);
  assert(!existsSync(join(mount, "home")));
  const added = { tools: [{ alias: "marker" }] };
  assert.partialDeepStrictEqual(await add("app/home"), added);
  otherDevice = true;
  assert.partialDeepStrictEqual(await add("home"), added);
  assert(!existsSync(home));
});

test("全局目录内异名清单共用已填充的锁，不能按项目移除锁项", async t => {
  const { put, file, manifest, link, body } = await linked(t);
  await manageDependencies("use", { target: await release(put) });
  const original = await readFile(manifest, "utf8");
  const consumerManifest = await put("home/other.yaml", original);
  const lock = file("home/jr.lock");
  const before = await readFile(lock);
  assert.equal(JSON.parse(before.toString()).plugins.extra.version, "1.0.0");
  await assert.rejects(manageDependencies("remove", extra, { consumerManifest }), /全局/);
  assert.equal(await readFile(consumerManifest, "utf8"), original);
  assert.equal(await readFile(manifest, "utf8"), original);
  assert.deepEqual(await readFile(lock), before);
  assert.deepEqual(await readFile(link), body);
});

test("同一别名换了来源，不能撤销旧来源的同名命令", async t => {
  const { put, manifest, link, body } = await linked(t);
  await put("other/jr.yaml", tool);
  await put("other/main.mjs", 'console.log("other");');
  await writeFile(manifest, JSON.stringify({ plugins: { marker: "../other/jr.yaml" } }));
  await assert.rejects(manageDependencies("unlink", stamp), /来源/);
  assert.deepEqual(await readFile(link), body);
  await manageDependencies("remove", marker);
  assert.deepEqual(await readFile(link), body);
});

test("丢失声明的链接不妨碍无关接入，但不能让同别名同命令的另一源码接管", async t => {
  const { file, put, manifest, link, body } = await linked(t);
  await writeFile(manifest, "plugins: {}\n");
  await manageDependencies("use", { target: await release(put) });
  const lock = file("home/jr.lock");
  const original = await readFile(manifest);
  const before = await stat(manifest, { bigint: true });
  const saved = await readFile(lock);
  assert.deepEqual(await readFile(link), body, "无关接入不得移除或重写旧链接");
  await put("other/jr.yaml", tool);
  await put("other/main.mjs", 'console.log("other");');
  const addOther = () => manageDependencies("add", { target: file("other") });
  await assert.rejects(addOther, error => {
    assert(error instanceof Error);
    assert(error.message.includes(link), error.message);
    assert.match(error.message, /恢复.*原绑定/);
    return true;
  });
  const after = await stat(manifest, { bigint: true });
  assert.deepEqual([after.ino, after.ctimeNs], [before.ino, before.ctimeNs], "必须在保存清单前拒绝接管");
  assert.deepEqual(await readFile(manifest), original);
  assert.deepEqual(await readFile(lock), saved);
  assert.deepEqual(await readFile(link), body);

  // 同名命令不经 marker 分派，不能仅按文件名阻止接入或撤销旧文件。
  await put("other/jr.yaml", { ...tool, name: "independent" });
  assert.partialDeepStrictEqual(await addOther(), { tools: [{ alias: "independent" }] });
  await manageDependencies("remove", { target: "independent" });
  assert.deepEqual(await readFile(link), body);

  // 只改正文，仍有同一标记：不应再阻止接入，也不能把外来文件纳入管理。
  await put("other/jr.yaml", tool);
  const edited = body.toString() + "echo custom\n";
  await writeFile(link, edited);
  assert.partialDeepStrictEqual(await addOther(), { tools: [{ alias: "marker" }] });
  assert.equal(await readFile(link, "utf8"), edited);
});

test("不能分阶段接管旧链接：同别名的异源即使只导出 other 也不能接入", async t => {
  const { file, put, manifest, link, body } = await linked(t);
  const empty = "plugins: {}\n";
  await writeFile(manifest, empty);
  await put("other/jr.yaml", { name: "marker", exports: { cli: { other: "main.mjs" } } });
  await put("other/main.mjs", 'console.log("other");');
  await assert.rejects(manageDependencies("add", { target: file("other") }), /plugins\.marker.*恢复.*原绑定/);
  assert.equal(await readFile(manifest, "utf8"), empty);
  assert(!existsSync(file("home/jr.lock")));
  assert.deepEqual(await readFile(link), body);
});

test("不能分阶段接管旧链接：已有异源绑定新增 stamp 后拒绝更新，仍允许无关接入和移除异源", async t => {
  const { put, manifest, link, body } = await linked(t);
  const plugins = { marker: "../other/jr.yaml" };
  await writeFile(manifest, JSON.stringify({ plugins }));
  const other = { name: "marker", exports: { cli: { other: "main.mjs" } } };
  await put("other/jr.yaml", other);
  await put("other/main.mjs", 'console.log("other");');
  await manageDependencies("use", { target: await release(put) });
  const original = await readFile(manifest);
  await put("other/jr.yaml", { ...other, exports: { cli: { ...other.exports.cli, stamp: "main.mjs" } } });
  await assert.rejects(manageDependencies("update", marker), /plugins\.marker.*恢复.*原绑定/);
  assert.deepEqual(await readFile(manifest), original);
  await manageDependencies("remove", marker);
  assert.deepEqual(await readFile(link), body);
});

function runLink(path: string, link: string) {
  const result = spawnSync(windows ? process.env.ComSpec! : link, windows ? ["/d", "/c", relative(path, link)] : [], {
    cwd: path, encoding: "utf8", timeout: 45_000,
  });
  if (result.error) throw result.error;
  return result;
}

test("缺少原绑定时保留链接并提示恢复，重新接入原源码后全局移除才一并清除", async t => {
  const { path, file, link, manifest, body } = await linked(t);
  await writeFile(manifest, "plugins: {}\n");
  const failed = runLink(path, link);
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /marker/);
  await assert.rejects(manageDependencies("unlink", stamp), error => {
    assert(error instanceof Error);
    for (const hint of [link, "JR_HOME", "备份", "来源", "global-jr unlink stamp"]) {
      assert(error.message.includes(hint), error.message);
    }
    return true;
  });
  assert.deepEqual(await readFile(link), body);
  await manageDependencies("add", { target: file("tool") });
  assert.deepEqual(await readFile(link), body);
  const restored = runLink(path, link);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(restored.stdout.trim(), "ok global stamp");
  await manageDependencies("remove", marker);
  assert.deepEqual(parse(await readFile(manifest, "utf8")).plugins, {});
  assert(!existsSync(link));
});

test("恢复同源绑定也不能接管保留 JR 标记、正文被改过的文件", async t => {
  const { file, link, manifest, body } = await linked(t);
  await writeFile(manifest, "plugins: {}\n");
  const edited = body.toString() + "echo custom\n";
  await writeFile(link, edited);
  await manageDependencies("add", { target: file("tool") });
  await assert.rejects(manageDependencies("unlink", stamp), error => error instanceof Error && error.message.includes(link));
  await manageDependencies("remove", marker);
  assert.equal(await readFile(link, "utf8"), edited);
});

test("旧 project run 链接在入口和源码失效后仍可撤销，保留原绑定", async t => {
  const { file, home, manifest, link, launcherEntry: entry } = await sourceTool(t);
  const original = await readFile(manifest);
  // 固定旧版标记和无 JR_CLI 的正文，不借用当前 link 的生成结果。
  const id = Buffer.from(JSON.stringify({ entry, alias: "marker", source: JSON.stringify("../tool/jr.yaml") })).toString("base64url");
  const legacy = windows
    ? '@rem jr:' + id + '\r\n@setlocal DisableDelayedExpansion\r\n@set "JR_HOME=%~dp0.."\r\n@set "JR_INVOKED_AS=global-jr"\r\n'
      + '@node "' + entry.replaceAll("%", "%%") + '" project run "marker" "stamp" %*\r\n'
    : '#!/bin/sh\n# jr:' + id + '\nexport JR_HOME="$(dirname "$0")/.."\nexport JR_INVOKED_AS=global-jr\n'
      + "exec node '" + entry.replaceAll("'", "'\\''") + "' project run \"marker\" \"stamp\" \"$@\"\n";
  await fs.mkdir(join(home, "bin"));
  await writeFile(link, legacy, { mode: 0o755 });
  await rename(file("tool"), file("moved"));
  await manageDependencies("unlink", stamp);
  assert(!existsSync(link));
  assert.deepEqual(await readFile(manifest), original);
});

async function linkedPackage(t: TestContext) {
  const workspace = await projectWorkspace(t);
  const { home, file, put, cleanup } = workspace;
  await put("home/package.json", { dependencies: { "@lab/tool": "1.0.0" } });
  const manifest = await put("home/jr.yaml", { plugins: { marker: { package: "@lab/tool" } } });
  await put("home/node_modules/@lab/tool/package.json", { name: "@lab/tool", version: "1.0.0" });
  await put("home/node_modules/@lab/tool/main.mjs", "console.log(1);");
  const pkg = await put("home/node_modules/@lab/tool/jr.yaml", tool);
  const link = commandFile(home, stamp.target);
  await manageDependencies("link", stamp, { launcherEntry: sourceLauncher });
  const body = await readFile(link);
  // 即使误入包管理路径也只允许找到临时替身。
  const path = process.env.PATH;
  cleanup.defer(() => { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; });
  process.env.PATH = file("fake");
  if (windows) await put("fake/node_modules/pnpm/bin/pnpm.mjs",
    'import { writeFileSync } from "node:fs"; writeFileSync(process.env.JR_HOME + "/started", "");');
  else await fs.chmod(await put("fake/pnpm", '#!/bin/sh\n: > "$JR_HOME/started"\n'), 0o755);
  return { ...workspace, manifest, pkg, link, body };
}

test("全局包操作在启动 pnpm 前拒绝显式目标，包撤下导出后仍能撤销原链接", async t => {
  const { manifest, file, pkg, link, body } = await linkedPackage(t);
  await assert.rejects(manageDependencies("install", {}, manifest), /全局.*consumerManifest/);
  assert(!existsSync(file("home/started")));
  assert.deepEqual(await readFile(link), body);
  assert.deepEqual(parse(await readFile(pkg, "utf8")), tool);
  await writeFile(pkg, "exports: {}\n");
  await manageDependencies("unlink", stamp);
  assert(!existsSync(link));
});

test("同名文件链接即使指向原启动器也不能代替受管文件", { skip: windows }, async t => {
  const { file, link, body } = await linked(t);
  const outside = file("original");
  await rename(link, outside);
  await symlink(outside, link);
  await assert.rejects(manageDependencies("unlink", stamp), error => error instanceof Error && error.message.includes(link));
  assert.equal(await fs.readlink(link), outside);
  assert.deepEqual(await readFile(outside), body);
});

test("读取归属后被同字节同权限的另一文件替换，不能继续撤销", async t => {
  const { file, link, body, cleanup } = await linked(t);
  const replacement = file("replacement");
  await fs.copyFile(link, replacement);
  const info = await stat(replacement, { bigint: true });
  const original = await stat(link, { bigint: true });
  assert.notEqual(info.ino, original.ino);
  assert.equal(info.mode, original.mode);
  const read = fs.readFile;
  let swapped = false;
  const stub = t.mock.method(fs, "readFile", async (...args: Parameters<typeof read>) => {
    const content = await read(...args);
    if (args[0] === link && !swapped) {
      await rename(replacement, link);
      swapped = true;
    }
    return content;
  });
  cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  await assert.rejects(manageDependencies("unlink", stamp), /变化/);
  assert(swapped);
  assert.equal((await stat(link, { bigint: true })).ino, info.ino);
  assert.deepEqual(await readFile(link), body);
});

// 只中断首次写入，让回滚仍能在原路径完整写回旧版。
async function interruptLinkWrite(
  t: TestContext, link: string, run: () => Promise<unknown>, replace?: () => Promise<void>,
) {
  const open = fs.open;
  let failed = false;
  const stub = t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[0] === link && !failed) {
      const write = handle.writeFile.bind(handle);
      t.mock.method(handle, "writeFile", async (data: string | Uint8Array) => {
        await write(data.slice(0, Math.floor(data.length / 2)));
        await replace?.();
        failed = true;
        throw new Error("injected partial write");
      });
    }
    return handle;
  });
  syncBuiltinESMExports();
  try {
    let diagnostic = "";
    await assert.rejects(run, error => {
      assert(error instanceof Error);
      diagnostic = error.message;
      return /injected partial write/.test(diagnostic);
    });
    assert(failed, "没有在写入部分正文后中断");
    return diagnostic;
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
}

test("新建链接中途写失败不留占位，可直接重试", async t => {
  const { create, link } = await sourceTool(t);
  await interruptLinkWrite(t, link, create);
  await assert.rejects(fs.lstat(link), { code: "ENOENT" });
  await create();
  await manageDependencies("unlink", stamp);
});

test("新建链接中途写失败，清理时不能删除并发换入的同字节文件", async t => {
  const { create, file, link } = await sourceTool(t);
  let replacementIno: bigint | undefined;
  let partial: Buffer | undefined;
  await interruptLinkWrite(t, link, create, async () => {
    const replacement = file("replacement");
    await fs.copyFile(link, replacement);
    partial = await readFile(replacement);
    replacementIno = (await stat(replacement, { bigint: true })).ino;
    await rename(replacement, link);
  });
  assert.equal((await stat(link, { bigint: true })).ino, replacementIno);
  assert.deepEqual(await readFile(link), partial);
});

async function linkedRelease({ home, file, put }: Workspace) {
  await manageDependencies("use", { target: await release(put) });
  await manageDependencies("link", extra);
  const link = commandFile(home, extra.target);
  const lock = file("home/jr.lock");
  return { link, lock, saved: await readFile(lock), body: await readFile(link) };
}

// 用真实文件替换作屏障。观察期间写入者停在同一现场，查询和竞争操作仍走各自的入口。
function beforePublish(t: TestContext, { cleanup }: Workspace, file: string, observe: () => Promise<void>) {
  const move = fs.rename;
  let reached = false;
  const stub = t.mock.method(fs, "rename", async (from: string, to: string) => {
    if (to === file && !reached) {
      reached = true;
      await observe();
    }
    await move(from, to);
  });
  cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  t.after(() => assert(reached, "未在发布前观察到 " + file));
}

for (const name of ["jr.yaml", "jr.lock"]) {
  test("全局 remove 撤链后同字节替换 " + name + "，保留外来文件并恢复旧链接", async t => {
    const workspace = await projectWorkspace(t);
    const { file, cleanup } = workspace;
    const { link, lock, saved, body } = await linkedRelease(workspace);
    const manifest = file("home/jr.yaml");
    const original = await readFile(manifest);
    const target = file("home/" + name);
    const replacement = file("replacement");
    await fs.copyFile(target, replacement);
    const { ino } = await stat(replacement, { bigint: true });
    assert.notEqual(ino, (await stat(target, { bigint: true })).ino);
    const unlink = fs.unlink;
    const stub = t.mock.method(fs, "unlink", async (path: string) => {
      await unlink(path);
      if (path === link) await rename(replacement, target);
    });
    cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
    syncBuiltinESMExports();
    await assert.rejects(manageDependencies("remove", extra), error =>
      error instanceof Error && error.message.includes(target) && /变化/.test(error.message));
    assert.equal((await stat(target, { bigint: true })).ino, ino);
    assert.deepEqual(await readFile(manifest), original);
    assert.deepEqual(await readFile(lock), saved);
    assert.deepEqual(await readFile(link), body);
  });
}

test("全局 remove 途中竞争 link 必须失败，不能在绑定移除后留下孤链", { timeout: 15_000 }, async t => {
  const workspace = await projectWorkspace(t);
  const { file } = workspace;
  const { link, lock } = await linkedRelease(workspace);
  const manifest = file("home/jr.yaml");
  let conflict: unknown;
  beforePublish(t, workspace, manifest, async () => {
    // 让 remove 完成后再断言：旧版会让两个操作都成功。
    await manageDependencies("link", extra).catch((error: unknown) => { conflict = error; });
  });
  await manageDependencies("remove", extra);
  assert.deepEqual(parse(await readFile(manifest, "utf8")).plugins, {});
  assert.deepEqual(JSON.parse(await readFile(lock, "utf8")).plugins, {});
  await assert.rejects(fs.lstat(link), { code: "ENOENT" }, "声明和锁已移除，竞争 link 却留下了孤链");
  assert(conflict instanceof Error, "同一全局环境的 link 未报告竞争");
  assert.match(conflict.message, /全局.*重试/);
  await manageDependencies("use", { target: file("feed/jr.yaml") });
  await manageDependencies("link", extra);
});

test("全局 update 途中可执行的发行直链与查询版本一致，允许短暂无链", async t => {
  const workspace = await projectWorkspace(t);
  const { path, put } = workspace;
  const { link, lock } = await linkedRelease(workspace);
  function run() {
    const result = runLink(path, link);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  assert.equal((await globalPins()).extra.version, "1.0.0");
  assert.equal(run(), "1");
  await release(put, 2);
  beforePublish(t, workspace, lock, async () => {
    const version = (await globalPins()).extra?.version;
    if (existsSync(link)) assert.equal(run() + ".0.0", version, "直链先于绑定换版");
  });
  await manageDependencies("update", extra);
  assert.equal((await globalPins()).extra.version, "2.0.0");
  assert.equal(run(), "2");
});

test("全局写入期间按别名安装包须互斥，预取发行版仍可用且不改绑定", { timeout: 15_000 }, async t => {
  const workspace = await linkedPackage(t);
  const { manifest, link, body, file, put } = workspace;
  const original = await readFile(manifest);
  const target = await release(put);
  await put("other/jr.yaml", { name: "other" });
  beforePublish(t, workspace, manifest, async () => {
    for (const alias of ["marker", "marker@2.0.0"]) {
      await assert.rejects(manageDependencies("install", { target: alias }), /全局.*重试/, alias);
    }
    assert(!existsSync(file("home/started")));
    const prefetched = await manageDependencies("install", { target });
    const expected = { name: "extra", version: "1.0.0" };
    assert.partialDeepStrictEqual(prefetched, expected);
    assert("manifests" in prefetched);
    await rename(file("feed"), file("offline"));
    assert.partialDeepStrictEqual(parse(await readFile(prefetched.manifests[0], "utf8")), expected);
    assert.deepEqual(await readFile(manifest), original);
    assert(!existsSync(file("home/jr.lock")));
    assert.deepEqual(await readFile(link), body);
  });
  await manageDependencies("add", { target: file("other") });
});

test("全局写入排斥同一 Home 的 unlink 和安装，其他 Home 和普通项目仍可写", { timeout: 15_000 }, async t => {
  const workspace = await linked(t);
  const { home, put, file, manifest, link, body } = workspace;
  const input = { target: await release(put) };
  const project = await put("project/jr.yaml", { plugins: {} });
  beforePublish(t, workspace, manifest, async () => {
    await assert.rejects(manageDependencies("unlink", stamp), /全局.*重试/);
    await assert.rejects(manageDependencies("use", input), /全局.*重试/);
    await manageDependencies("use", input, project);
    try {
      process.env.JR_HOME = file("other-home");
      await manageDependencies("use", input);
    } finally {
      process.env.JR_HOME = home;
    }
  });
  await manageDependencies("use", input);
  for (const name of ["project", "other-home"]) {
    assert.equal(JSON.parse(await readFile(file(name + "/jr.lock"), "utf8")).plugins.extra.version, "1.0.0");
  }
  assert.deepEqual(await readFile(link), body);
  await manageDependencies("unlink", stamp);
});

test("换版途中 JR_HOME 改变，恢复原 Home 的锁和直链，不在新 Home 发布", async t => {
  const workspace = await projectWorkspace(t);
  const { home, file, put } = workspace;
  const { link, lock, saved, body } = await linkedRelease(workspace);
  await release(put, 2);
  const other = file("other");
  await fs.mkdir(other);
  beforePublish(t, workspace, lock, async () => { process.env.JR_HOME = other; });
  try {
    await assert.rejects(manageDependencies("update", extra), /JR_HOME.*变化/);
  } finally {
    process.env.JR_HOME = home;
  }
  assert.deepEqual(await readFile(lock), saved);
  assert.deepEqual(await readFile(link), body);
  assert.deepEqual(await readdir(other), []);
});

test("换版链接中途写失败时恢复原版启动文件和锁", async t => {
  const workspace = await projectWorkspace(t);
  const { link, lock, saved, body } = await linkedRelease(workspace);
  await release(workspace.put, 2);
  await interruptLinkWrite(t, link, () => manageDependencies("update", extra));
  assert.deepEqual(await readFile(link), body);
  assert.deepEqual(await readFile(lock), saved);
});

test("准备回滚时同字节的外来锁替换了新版锁，保留替换文件并报告路径", async t => {
  const workspace = await projectWorkspace(t);
  const { link, lock, saved } = await linkedRelease(workspace);
  await release(workspace.put, 2);
  const replacement = workspace.file("replacement");
  const write = fs.writeFile;
  let swapped: bigint | undefined;
  const stub = t.mock.method(fs, "writeFile", async (...args: Parameters<typeof write>) => {
    await write(...args);
    // 旧锁已备好、尚未写回。此时换入与当前锁同内容、不同身份的文件。
    if (typeof args[1] !== "string" || !saved.equals(Buffer.from(args[1]))) return;
    await fs.copyFile(lock, replacement);
    swapped = (await stat(replacement, { bigint: true })).ino;
    await rename(replacement, lock);
  });
  workspace.cleanup.defer(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  syncBuiltinESMExports();
  const diagnostic = await interruptLinkWrite(t, link, () => manageDependencies("update", extra));
  assert.notEqual(swapped, undefined);
  assert.equal((await stat(lock, { bigint: true })).ino, swapped);
  assert.equal(JSON.parse(await readFile(lock, "utf8")).plugins.extra.version, "2.0.0");
  assert(diagnostic.includes(lock), diagnostic);
});

for (const occupied of [false, true]) {
  test("撤销后写锁失败，" + (occupied ? "保留外来文件并报告未恢复路径" : "恢复原声明、锁和链接"), async t => {
    const workspace = await linked(t);
    const { file, manifest, link: unrelated, body: untouched } = workspace;
    const { link, lock, saved, body } = await linkedRelease(workspace);
    const original = await readFile(manifest);
    let removed = false;
    let changed = false;
    beforePublish(t, workspace, lock, async () => {
      removed = !existsSync(link);
      changed = !(await readFile(manifest)).equals(original);
      if (occupied) await writeFile(link, "external", { flag: "wx" });
      throw new Error("injected lock failure");
    });
    let diagnostic = "";
    await assert.rejects(manageDependencies("remove", extra), error => {
      assert(error instanceof Error);
      diagnostic = error.message;
      return true;
    });
    assert(removed && changed, "须在撤销链接、保存声明后中断写锁");
    assert.match(diagnostic, /injected lock failure/);
    assert.deepEqual(await readFile(manifest), original);
    assert.deepEqual(await readFile(lock), saved);
    assert.deepEqual(await readFile(unrelated), untouched);
    if (occupied) {
      assert.equal(await readFile(link, "utf8"), "external");
      assert(diagnostic.includes(link), diagnostic);
      const bin = file("home/bin");
      const backups = (await readdir(bin)).map(name => join(bin, name)).filter(path => path !== link && path !== unrelated);
      assert.equal(backups.length, 1);
      assert(diagnostic.includes(backups[0]), diagnostic);
      assert.deepEqual(await readFile(backups[0]), body);
    } else {
      assert.deepEqual(await readFile(link), body);
    }
  });
}
