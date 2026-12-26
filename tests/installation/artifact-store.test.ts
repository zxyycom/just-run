import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, symlink, unlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { ArtifactChecks, materializeArtifact } from "../../plugins/sources/artifact-store.ts";
import { discover } from "../../plugins/manager/discovery.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { projectWorkspace } from "../support/workspace.ts";

const code = 'import { readFileSync } from "node:fs";\n' +
  'console.log(JSON.parse(readFileSync(new URL("../jr.yaml", import.meta.url))).version);';
const sha256 = hash("sha256", code);
const entry = "bin/main.mjs";
const windows = process.platform === "win32";
const release = (version: string, url: string) => ({
  name: "stamp", version, exports: { cli: { stamp: entry } }, artifacts: { default: { [entry]: { url, sha256 } } },
});

async function versions(t: TestContext) {
  const { home, put, file } = await projectWorkspace(t);
  const app = await put("jr.yaml", "defs: {release: ./first.yaml}\nplugins: {old: $/defs/release}");
  await put("first.yaml", release("1.0.0", "./original.mjs"));
  const source = await put("original.mjs", code);
  await manageDependencies("install", {}, app);
  const { file: pinned } = await selectDependency(app, "old", "./first.yaml");
  await unlink(source);

  // 换来源、版本、制品地址；两边都已无原件，只能复用第一版的内容。
  const second = await put("second.yaml", release("2.0.0", "./unavailable.mjs"));
  const install = () => manageDependencies("install", { target: second });
  await install();
  assert.deepEqual(await discover(), []);
  await manageDependencies("use", { target: second });
  await manageDependencies("link", { target: "stamp" });
  const [active] = await discover();
  assert(active.kind === "cli");
  const original = join(dirname(pinned), entry);
  const blob = file("home/artifacts/sha256/" + sha256);
  function linkedVersion() {
    return execFileSync(windows ? process.env.ComSpec! : "./stamp", windows ? ["/d", "/c", "stamp.cmd"] : [], {
      cwd: join(home, "bin"), windowsHide: true, encoding: "utf8", timeout: 10_000,
      env: { PATH: [dirname(process.execPath), ...(windows ? [] : ["/usr/bin", "/bin"])].join(delimiter) },
    }).trim();
  }
  return { app, pinned, second, original, target: active.entry, blob, install, linkedVersion };
}

async function checkShared(original: string, target: string) {
  const a = await lstat(original, { bigint: true });
  const b = await lstat(target, { bigint: true });
  assert.equal(a.mode & 0o222n, 0n);
  assert.deepEqual([a.dev, a.ino], [b.dev, b.ino]);
}

test("跨来源版本共享只读硬链接，真实命令仍从所属版本读清单", async t => {
  const { original, target, linkedVersion } = await versions(t);
  await checkShared(original, target);
  assert.equal(linkedVersion(), "2.0.0");
  assert.equal((await discover())[0].version, "2.0.0");
});

test("同轮核验能识别等长坏件；另一项目仍可按原锁运行，重装后恢复共享", async t => {
  const { app, pinned, second, original, target, install, linkedVersion } = await versions(t);
  const checks = new ArtifactChecks();
  const verify = () => materializeArtifact(target, { sha256, url: "./unavailable.mjs" }, second, false, checks);
  await verify();
  await unlink(target);
  await writeFile(target, "x".repeat(code.length), { flag: "wx", mode: 0o400 });
  await assert.rejects(verify(), /摘要不符/);
  await assert.rejects(discover(), /摘要不符/);
  assert.equal((await selectDependency(app, "old", "./first.yaml")).file, pinned);
  assert.equal(await readFile(original, "utf8"), code);
  assert.partialDeepStrictEqual(JSON.parse(await readFile(pinned, "utf8")), { version: "1.0.0" });
  await install();
  assert.equal(linkedVersion(), "2.0.0");
  await checkShared(original, target);
  await unlink(original);
  await manageDependencies("install", {}, app);
  assert.equal((await selectDependency(app, "old", "./first.yaml")).file, pinned);
  await checkShared(original, target);
});

test("内容仓同名坏件不能被信任，仍有正确副本时可离线修复", async t => {
  const { app, blob, original, target, install, linkedVersion } = await versions(t);
  await unlink(blob);
  await writeFile(blob, "damaged", { flag: "wx", mode: 0o400 });
  await unlink(target);
  await assert.rejects(install(), /unavailable\.mjs/);
  await manageDependencies("install", {}, app);
  await install();
  await checkShared(original, target);
  assert.equal(await readFile(target, "utf8"), code);
  assert.equal(linkedVersion(), "2.0.0");
});

test("内容仓已有相同摘要也不能更换同版制品来源", async t => {
  const { second } = await versions(t);
  await writeFile(second, JSON.stringify(release("2.0.0", "./changed.mjs")));
  await assert.rejects(manageDependencies("update", { target: "stamp" }), /同版.*摘要/);
});

test("只核验摘要时也拒绝 JR_HOME 同名前缀的相邻目录", async t => {
  const { put } = await projectWorkspace(t);
  const target = await put("home-copy/bin/main.mjs", code);
  const source = await put("first.yaml", release("1.0.0", "./original.mjs"));
  await assert.rejects(materializeArtifact(target, { sha256, url: "./original.mjs" }, source, false), /超出目录/);
});

test("拒绝经目录链接写入内容仓，目标目录保持为空", async t => {
  const { file, home, put } = await projectWorkspace(t);
  const outside = file("outside");
  await mkdir(outside);
  await mkdir(home);
  await symlink(outside, file("home/artifacts"), windows ? "junction" : "dir");
  await put("original.mjs", code);
  const target = await put("first.yaml", release("1.0.0", "./original.mjs"));
  await assert.rejects(manageDependencies("install", { target }), /普通目录/);
  assert.deepEqual(await readdir(outside), []);
});
