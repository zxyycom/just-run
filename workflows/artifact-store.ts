// node workflows/artifact-store.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, readdir, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ArtifactChecks, materializeArtifact } from "../src/artifact-store.ts";
import { discover } from "../src/discovery.ts";
import { manageProject, selectProject } from "../src/install.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr artifacts-"));
const home = process.env.JR_HOME = join(lab.path, "home");
const app = join(lab.path, "jr.yaml");
const first = join(lab.path, "first.yaml");
const second = join(lab.path, "second.yaml");
const code = 'import { readFileSync } from "node:fs";\n' +
  'console.log(JSON.parse(readFileSync(new URL("../jr.yaml", import.meta.url))).version);';
const sha256 = hash("sha256", code);
const entry = "bin/main.mjs";
const publish = (file: string, version: string, url: string) => writeFile(file, JSON.stringify({
  name: "stamp", version, exports: { cli: { stamp: entry } }, artifacts: { default: { [entry]: { url, sha256 } } },
}));
const moduleFile = (file: string) => join(dirname(file), entry);
const windows = process.platform === "win32";
function linkedVersion() {
  return execFileSync(windows ? process.env.ComSpec! : "./stamp", windows ? ["/d", "/c", "stamp.cmd"] : [], {
    cwd: join(home, "bin"), env: { PATH: dirname(process.execPath) }, windowsHide: true, encoding: "utf8",
  }).trim();
}

await writeFile(app, "defs: {release: ./first.yaml}\nplugins: {old: $/defs/release}");
await publish(first, "1.0.0", "./original.mjs");
await writeFile(join(lab.path, "original.mjs"), code);
await manageProject("install", {}, app);
const { file: pinned } = await selectProject(app, "old", "./first.yaml");
await unlink(join(lab.path, "original.mjs"));

// 换来源、版本、制品地址；两边都已无原件，复用仍须保留所属版本的相对模块路径。
await publish(second, "2.0.0", "./unavailable.mjs");
const install = () => manageProject("install", { target: second });
await install();
assert.deepEqual(await discover(), []);
await manageProject("use", { target: second });
await manageProject("link", { target: "stamp" });
const [active] = await discover();
assert.equal(active.version, "2.0.0");
assert.equal(linkedVersion(), "2.0.0");
const blob = join(home, "artifacts", "sha256", sha256);
const original = moduleFile(pinned);
assert(active.kind === "cli");
const target = active.entry;
async function checkShared() {
  const a = await lstat(original, { bigint: true });
  const b = await lstat(target, { bigint: true });
  assert.equal(a.mode & 0o222n, 0n);
  assert.deepEqual([a.dev, a.ino], [b.dev, b.ino]);
}
await checkShared();

// 在同轮两次核验之间用等长坏件替换目录项；另一项目仍应能按锁使用旧版。
const checks = new ArtifactChecks();
const verify = () => materializeArtifact(target, { sha256, url: "./unavailable.mjs" }, second, false, checks);
await verify();
await unlink(target);
await writeFile(target, "x".repeat(code.length), { flag: "wx", mode: 0o400 });
await assert.rejects(verify(), /摘要不符/);
await assert.rejects(discover(), /摘要不符/);
assert.equal((await selectProject(app, "old", "./first.yaml")).file, pinned);
assert.equal(await readFile(original, "utf8"), code);
assert.equal(JSON.parse(await readFile(pinned, "utf8")).version, "1.0.0");
await install();
assert.equal(linkedVersion(), "2.0.0");
await unlink(original);
await manageProject("install", {}, app);
assert.equal((await selectProject(app, "old", "./first.yaml")).file, pinned);
await checkShared();

// 仓内的同名坏件不能被新安装信任；保留下来的正确版本可以补回内容仓。
await unlink(blob);
await writeFile(blob, "damaged", { flag: "wx", mode: 0o400 });
await unlink(target);
await assert.rejects(install(), /unavailable\.mjs/);
await manageProject("install", {}, app);
await install();
assert.equal(linkedVersion(), "2.0.0");

// 已有摘要也不能绕过同版保护或经目录链接落盘。
await publish(second, "2.0.0", "./changed.mjs");
await assert.rejects(manageProject("update", { target: "stamp" }), /同版.*摘要/);
const outside = join(lab.path, "outside");
await mkdir(outside);
process.env.JR_HOME = join(lab.path, "other-home");
await mkdir(process.env.JR_HOME);
await symlink(outside, join(process.env.JR_HOME, "artifacts"), windows ? "junction" : "dir");
await assert.rejects(install(), /普通目录/);
assert.deepEqual(await readdir(outside), []);
console.log("跨源跨版共享只读制品、独立锁和命令、离线修复、同版保护与拒绝目录链接通过。");
