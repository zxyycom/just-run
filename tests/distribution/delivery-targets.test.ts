import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { lstat, mkdtemp, mkdir, mkdtempDisposable, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { object } from "@just-run/contracts/values";
import { readJson } from "@just-run/dsl/document";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { extractDelivery, writeArchive } from "../../plugins/delivery/archive.ts";
import { main } from "../../plugins/delivery/install.ts";
import { installTree, verifyInstallation } from "../../plugins/delivery/managed.ts";
import { prepareNode } from "../../plugins/delivery/pnpm.ts";
import { checkPackageTarget, deliveryTarget, portableFile, type ProjectInputs } from "../../plugins/delivery/targets.ts";
import { projectWorkspace } from "../support/workspace.ts";

const platform = process.platform + "-" + process.arch;
const jr = { kind: "jr" as const, name: "just-run", version: "1.0.0" };
test("运行依赖的限制优先于作者声明，普通脚本和随版资料不限制 JR", () => {
  for (const path of ["just-run.min.mjs", "clients/python/jr_client/py.typed"]) {
    assert.equal(portableFile(path, Buffer.from("")), true, path);
  }
  assert.equal(portableFile("project/script.mjs", Buffer.from([0xff, 0x41])), false);
  assert.equal(portableFile("project/package.json", Buffer.from('{"engines":{"node":">=24"}}')), true);
  for (const [path, data] of [
    ["jr/packages/native.node", "native"],
    ["project/tool.mjs", "\x00\x01"],
    ["package.json", '{"cpu":["arm64"]}'],
    ["project/node_modules/tool/package.json", JSON.stringify({ os: [process.platform] })],
    ["project/package.json", '{"requiresBuild":true,"\\u0072equiresBuild":false}'],
    ["project/docs/helper.cjs", "MZ"],
    ["project/node_modules/tool/package.json", '{"libc":["musl"]}'],
    ["project/.jr-releases/a/jr.yaml", "deliveryPortable: false"],
  ]) assert.equal(portableFile(path, Buffer.from(data)), false, path);
});

const lockVersion = "lockfileVersion: '9.0'\n";
const importers = "importers:\n  .:\n    optionalDependencies:\n      tool: {specifier: 1.0.0, version: 1.0.0}\n";
const lockHeader = lockVersion + importers;
const packages = "packages:\n  tool@1.0.0:\n    resolution: {integrity: sha512-" + hash("sha512", "tool", "base64") + "}\n";
const snapshots = "snapshots:\n  tool@1.0.0: {requiresBuild: false}\n";
const lock = lockHeader + packages + snapshots;
const restrictedLock = lockHeader + packages + "    os: [linux]\n" + snapshots;
const workspaceLock = lockHeader + "  packages/demo: {}\n" + packages + snapshots;
const invalidLocks = [
  [lockHeader + "packages: {}\n" + packages + snapshots, /pnpm-lock\.yaml.*重复键/],
  [lockHeader + "packages: &pins {}\nsnapshots: *pins", /pnpm-lock\.yaml.*别名/],
  [lock + "---\n{}", /pnpm-lock\.yaml.*单个文档/],
] as const;
const overLimit = 1024 * 1024 + 1;

test("生产锁按 9.0 的包和快照判平台，大锁不能掩盖限制，坏锁不能声明通用", () => {
  // 限制放在第 1 MiB 之后，截断或跳过大锁都不能通过正反对照。
  const padding = "#".padEnd(overLimit, "x") + "\n";
  const path = "project/pnpm-lock.yaml";
  assert.equal(portableFile(path, Buffer.from(padding + lock)), true);
  assert.equal(portableFile(path, Buffer.from(padding + restrictedLock)), false);
  assert.equal(portableFile(path, Buffer.from(padding + lock.replace("requiresBuild: false", "requiresBuild: true"))), false);
  for (const text of [
    lockHeader + packages + "    cpu: [x64]\n" + snapshots,
    lock.replace("requiresBuild: false", "requiresBuild: 0"),
  ]) assert.equal(portableFile(path, Buffer.from(text)), false, text);
  assert.equal(portableFile("jr/pnpm-lock.yaml", Buffer.from(lock)), true);
  for (const text of [
    lock.replace("9.0", "8.0"), importers + packages + snapshots, lockVersion + packages + snapshots,
    lockHeader + "packages: []", lockHeader + "packages: {}\nsnapshots: {tool: null}",
    ...invalidLocks.map(([text]) => text),
  ]) assert.equal(portableFile("jr/pnpm-lock.yaml", Buffer.from(text)), false, text);
});

test("归档按项目包布局区分锁样本和生产锁，同名 JR 清单仍可否决通用", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = "project/pnpm-lock.yaml";
  const identity = { kind: "app" as const, name: "demo", version: "1.0.0" };
  const app = { manifests: new Set(["project/jr.yaml"]), packages: new Set<string>() };
  const withPlugin = { ...app, manifests: new Set(["project/jr.yaml", path]) };
  const entry = await put("tree/start.mjs", "// start");
  await put("tree/jr/just-run.min.mjs", "// jr");
  await put("tree/defaults/deployment.json", {});
  await put("tree/project/jr.yaml", { name: "demo", version: "1.0.0", deliveryPortable: true, resources: ["pnpm-lock.yaml"] });
  async function format(name: string, text: string, inputs = app) {
    const archive = file(name + ".mjs"), stage = file(name);
    await put("tree/" + path, text);
    await writeArchive(entry, file("tree"), archive, identity, { portable: true, inputs });
    await mkdir(stage);
    const delivery = await extractDelivery(archive, stage);
    assert.equal(await readFile(join(stage, path), "utf8"), text);
    assert.equal(delivery.inputs?.manifests.has(path) === true, inputs.manifests.has(path), name);
    return delivery.target.format;
  }
  assert.equal(await format("os-sample", restrictedLock), 2);
  assert.equal(await format("text", "example: ["), 2);
  const veto = "deliveryPortable: false\n";
  assert.equal(await format("veto-sample", veto), 2);
  assert.equal(await format("manifest", "deliveryPortable: true\n", withPlugin), 2);
  assert.equal(await format("veto", veto, withPlugin), 1);

  await put("tree/project/package.json", { name: "demo", optionalDependencies: { tool: "1.0.0" } });
  assert.equal(await format("portable", lock), 2);
  assert.equal(await format("os", restrictedLock), 1);
  // 只有归档掌握根包布局。单看项目输入表不能把工作区锁当作资源样本。
  assert.equal(portableFile(path, Buffer.from(workspaceLock), app), false);
});

test("交付准备原样保留包与锁的字节，拒绝重复键、别名和多文档", async t => {
  const { file, put } = await projectWorkspace(t);
  const pkg = '{"optionalDependencies":{"tool":"1.0.0"}}';
  const largePackage = pkg.padEnd(overLimit);
  const largeLock = (lock + "#").padEnd(overLimit, "x");
  await put("src/package.json", largePackage);
  await put("src/pnpm-lock.yaml", largeLock);
  await mkdir(file("target"));
  await prepareNode(file("src"), file("target"));
  assert.equal(await readFile(file("target/package.json"), "utf8"), largePackage);
  assert.equal(await readFile(file("target/pnpm-lock.yaml"), "utf8"), largeLock);
  await mkdir(file("invalid"));
  await put("src/package.json", pkg);
  for (const [yaml, error] of [
    ...invalidLocks,
    [workspaceLock, /pnpm-lock\.yaml.*不支持工作区/],
  ] as const) {
    await put("src/pnpm-lock.yaml", yaml);
    await assert.rejects(prepareNode(file("src"), file("invalid")), error);
    await assert.rejects(lstat(file("invalid/pnpm-lock.yaml")), { code: "ENOENT" });
  }
  await put("src/pnpm-lock.yaml", lock);
  await put("src/package.json", '{"os":["other"],"\\u006fs":[]}');
  await assert.rejects(prepareNode(file("src"), file("invalid")), /package\.json.*重复键/);
  await assert.rejects(lstat(file("invalid/package.json")), { code: "ENOENT" });
});

test("改写本地包路径时保留深层元数据，不因缩进放大清单或把非有限数改为 null", async t => {
  const { file, put } = await projectWorkspace(t);
  // 被点名省略的可选包仍需改写绝对路径，无需准备真实 tgz 或运行 pnpm。
  const ignored = "ignoredOptionalDependencies: [tool]\n";
  await put("src/pnpm-workspace.yaml", ignored);
  await put("src/pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters:\n  .: {}\n" + ignored);
  const spec = JSON.stringify("file:" + file("src/tool.tgz"));
  const manifest = (value: string) => '{"version":"1.0.0","optionalDependencies":{"tool":' + spec + '},"extra":' + value + '}';
  async function rewrite(target: string, extra: string) {
    await put("src/package.json", manifest(extra));
    await mkdir(file(target));
    await prepareNode(file("src"), file(target));
    const pkg = await readJson(file(target + "/package.json"));
    assert(object(pkg));
    assert.deepEqual(pkg.optionalDependencies, { tool: "file:./tool.tgz" });
    assert.deepEqual(pkg.extra, JSON.parse(extra));
  }
  await rewrite("deep", "[".repeat(101) + "1" + "]".repeat(101));
  // 另一份包清单还用作 JR 数据。64 层、8192 项，逐层缩进两个空格就会多出 1 MiB。
  await rewrite("referenced", "[".repeat(64) + Array(8192).fill(0).join(",") + "]".repeat(64));
  const project = await put("referenced/jr.yaml", { version: "./package.json#/version" });
  assert.equal((await readAll(project)).version, "1.0.0");

  await put("src/package.json", manifest('{"n":1e999}'));
  await mkdir(file("invalid"));
  await assert.rejects(prepareNode(file("src"), file("invalid")), /package\.json.*非有限数/);
  await assert.rejects(lstat(file("invalid/package.json")), { code: "ENOENT" });
});

test("同一份 JSON 作运行包可通过安装和启动前复核，显式作为 JR 清单时仍限字节和节点", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = "project/lib/package.json";
  const runtime = { packages: new Set([path]), manifests: new Set<string>() };
  const both = { ...runtime, manifests: new Set([path]) };
  const identity = { kind: "app" as const, name: "app", version: "1.0.0" };
  function install(name: string, inputs: ProjectInputs) {
    return installTree(file("stage"), file(name), identity, false, undefined, { ...deliveryTarget(), inputs });
  }
  async function rejectInstallation(inputs: ProjectInputs, reason: RegExp) {
    await assert.rejects(install("invalid", inputs), reason);
    await assert.rejects(lstat(file("invalid")), { code: "ENOENT" });
  }
  const component = { name: "lib", version: "2.0.0" };
  const pkg = { ...component, description: "x".repeat(overLimit) };
  const large = JSON.stringify(pkg);
  const many = JSON.stringify({ ...component, data: Array(100_000).fill(0) });
  for (const [name, text, error] of [
    ["bytes", large, /lib[/\\]package\.json.*1 MiB/],
    ["nodes", many, /lib[/\\]package\.json.*过大/],
  ] as const) {
    await put("stage/" + path, text);
    const bytes = Buffer.from(text);
    assert.equal(portableFile(path, bytes, runtime), true, name);
    await install(name, runtime);
    assert.deepEqual(await verifyInstallation(file(name)), identity);
    const manifest = await readJson(file(name + "/manifest.json"));
    assert.partialDeepStrictEqual(manifest, { files: { [path]: { component, hash: hash("sha256", bytes) } } });
    assert.equal(portableFile(path, bytes, both), false, name);
    await rejectInstallation(both, error);
  }
  await put("stage/" + path, { engines: { node: "<22" } });
  await rejectInstallation(both, /lib[/\\]package\.json.*engines\.node/);
  const restricted = JSON.stringify({ ...pkg, os: ["!" + process.platform] });
  await put("stage/" + path, restricted);
  assert.equal(portableFile(path, Buffer.from(restricted), runtime), false);
  await rejectInstallation(runtime, /lib[/\\]package\.json.*os 与当前平台/);
  await writeFile(file("stage/" + path), Buffer.from('{"name":"\xff"}', "latin1"));
  await rejectInstallation(runtime, /lib[/\\]package\.json.*UTF-8/);
});

test("发行快照按锁定平台而非报告大小判断，不接受损坏或歧义记录", () => {
  const path = "project/.jr-releases/a/.dependencies/b/release.json";
  const report = { name: "tool", version: "1.0.0", platform: "default", files: { "index.mjs": hash("sha256", "") } };
  for (const [target, expected] of [["default", true], [platform, false]] as const) {
    const text = JSON.stringify({ ...report, platform: target }).padStart(overLimit);
    assert.equal(portableFile(path, Buffer.from(text)), expected, target);
  }
  for (const text of [
    JSON.stringify({ ...report, files: { "index.mjs": "bad" } }),
    '{"platform":"linux-x64",' + JSON.stringify(report).slice(1),
  ]) assert.equal(portableFile(path, Buffer.from(text)), false, text);
});

test("包要求接受当前机和纯排除名单，显式排除和无效声明不能被忽略", () => {
  const path = "project/package.json";
  checkPackageTarget({ os: ["!other"], cpu: process.arch }, path);
  assert.throws(() => checkPackageTarget({ os: [process.platform, "!" + process.platform] }, path), /os 与当前平台/);
  assert.throws(() => checkPackageTarget({ engines: ">=24" }, path), /engines/);
  assert.throws(() => checkPackageTarget({ cpu: [false] }, path), /cpu/);
});

test("链接布局使已声明的 JR 归档保留制作机限制", async () => {
  const root = await mkdtemp(join(tmpdir(), "jr-targets-"));
  try {
    const tree = join(root, "tree"), archive = join(root, "bundle.mjs"), stage = join(root, "stage");
    await mkdir(tree);
    await mkdir(stage);
    const entry = join(tree, "just-run.min.mjs");
    await writeFile(entry, "export {}\n");
    await symlink("just-run.min.mjs", join(tree, "alias.mjs"));
    await writeArchive(entry, tree, archive, jr, { portable: true });
    assert.equal((await extractDelivery(archive, stage)).target.platform, platform);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("通用包安装及升级保留要求，旧清单仍严格校验平台", async () => {
  const root = await mkdtemp(join(tmpdir(), "jr-target-install-"));
  try {
    const tree = join(root, "tree"), archive = join(root, "bundle.mjs"), installer = join(root, "install.mjs"), dest = join(root, "installed");
    await mkdir(tree);
    await writeFile(join(tree, "just-run.min.mjs"), "// entry\n");
    await writeFile(installer, "// installer\n");
    await writeArchive(installer, tree, archive, jr, { portable: true });
    await main(["--from", archive, "--dir", dest]);
    const path = join(dest, "manifest.json");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    assert.equal(manifest.format, 2);
    assert.equal(manifest.platform, "any");
    await verifyInstallation(dest);
    const legacy = join(root, "legacy.mjs");
    await writeArchive(installer, tree, legacy, jr);
    await main(["--from", legacy, "--dir", dest, "--upgrade"]);
    const old = JSON.parse(await readFile(path, "utf8"));
    assert.equal(old.format, 1);
    assert.equal(old.platform, platform);
    await main(["--from", archive, "--dir", dest, "--upgrade"]);
    assert.equal(JSON.parse(await readFile(path, "utf8")).platform, "any");
    manifest.format = 3;
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(verifyInstallation(dest), /格式/);
    manifest.format = 2;
    manifest.platform = platform;
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(verifyInstallation(dest), /平台/);
    manifest.platform = "any";
    manifest.node = "0.0.0";
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(verifyInstallation(dest), /Node/);
    manifest.node = old.node;
    manifest.format = 1;
    manifest.platform = "other-platform";
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(verifyInstallation(dest), /平台/);
    await assert.rejects(main(["--from", archive, "--dir", dest, "--upgrade"]), /平台/);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), manifest);
    assert.equal(await readFile(join(dest, "just-run.min.mjs"), "utf8"), "// entry\n");
    manifest.platform = "any";
    await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(verifyInstallation(dest), /平台/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("目标机只接受符合实际运行包要求的候选，启动也要核对；可升级替换不再兼容的旧包", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-target-package-"));
  const tree = join(lab.path, "tree"), dest = join(lab.path, "installed");
  const pkg = "packages/lib/package.json";
  await mkdir(join(tree, "packages/lib"), { recursive: true });
  const entry = join(tree, "just-run.min.mjs");
  await writeFile(entry, "// jr");
  const valid = { name: "lib", version: "1.0.0", engines: { node: ">=24.18" } };
  async function archive(name: string, overrides: object) {
    await writeFile(join(tree, pkg), JSON.stringify({ ...valid, ...overrides }));
    const file = join(lab.path, name + ".mjs");
    await writeArchive(entry, tree, file, jr, { portable: true });
    return ["--from", file, "--dir", dest];
  }
  const original = await archive("original", {});
  await main(original);
  const file = join(dest, "manifest.json");
  const before = await readFile(file, "utf8");
  for (const [key, restriction, error] of [
    ["node", { engines: { node: "<22" } }, /engines\.node/],
    ["os", { os: ["!" + process.platform] }, /os 与当前平台/],
    ["cpu", { cpu: ["other-arch"] }, /cpu 与当前平台/],
  ] as const) {
    const args = await archive(key, restriction);
    await assert.rejects(main([...args, "--upgrade"]), error);
    assert.equal(await readFile(file, "utf8"), before);
  }
  await verifyInstallation(dest);
  // 模拟在另一个 Node 版本下安装的完整旧包，保持文件和记录摘要一致。
  const older = JSON.stringify({ ...valid, engines: { node: "<22" } });
  const manifest = JSON.parse(before);
  manifest.files[pkg].hash = hash("sha256", older);
  await writeFile(join(dest, pkg), older);
  await assert.rejects(verifyInstallation(dest), /受管文件已改变/);
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(verifyInstallation(dest), /engines\.node/);
  await main([...original, "--upgrade"]);
  await verifyInstallation(dest);
});

test("在线发行声明与平台选版同时决定安装要求", async () => {
  const root = await mkdtemp(join(tmpdir(), "jr-online-target-"));
  try {
    const entry = "// JR\n", feed = join(root, "jr.yaml");
    await writeFile(join(root, "just-run.min.mjs"), entry);
    const sample = "deliveryPortable: false\n";
    await writeFile(join(root, "example.yaml"), sample);
    const artifact = {
      "just-run.min.mjs": { url: "./just-run.min.mjs", sha256: hash("sha256", entry) },
      "examples/jr.yaml": { url: "./example.yaml", sha256: hash("sha256", sample) },
    };
    const doc = { name: "just-run", version: "1.0.0", deliveryPortable: true, exports: { cli: { jr: "./just-run.min.mjs" } }, artifacts: { default: artifact } };
    await writeFile(feed, JSON.stringify({ ...doc, deliveryPortable: "true" }));
    await assert.rejects(main(["--source", feed, "--dir", join(root, "invalid")]), /deliveryPortable/);
    await writeFile(feed, JSON.stringify({ $merge: [doc] }));
    const portable = join(root, "portable");
    await main(["--source", feed, "--dir", portable]);
    const before = await readFile(join(portable, "manifest.json"), "utf8");
    assert.partialDeepStrictEqual(JSON.parse(before), { format: 2, platform: "any" });
    assert.equal(await readFile(join(portable, "examples/jr.yaml"), "utf8"), sample);
    const pkg = "node_modules/@example/lib/package.json";
    const bytes = JSON.stringify({ engines: { node: "<22" } });
    await writeFile(join(root, "lib.json"), bytes);
    const lib = { url: "./lib.json", sha256: hash("sha256", bytes) };
    await writeFile(feed, JSON.stringify({ ...doc, artifacts: { default: { ...artifact, [pkg]: lib } } }));
    await assert.rejects(main(["--source", feed, "--dir", portable, "--upgrade"]), /engines\.node/);
    assert.equal(await readFile(join(portable, "manifest.json"), "utf8"), before);
    await verifyInstallation(portable);
    await writeFile(join(root, "helper.node"), "native");
    const native = { url: "./helper.node", sha256: hash("sha256", "native") };
    await writeFile(feed, JSON.stringify({ ...doc, artifacts: { default: { ...artifact, "helper.node": native } } }));
    const withNative = join(root, "native");
    await main(["--source", feed, "--dir", withNative]);
    assert.equal(JSON.parse(await readFile(join(withNative, "manifest.json"), "utf8")).platform, platform);
    await writeFile(feed, JSON.stringify({ ...doc, artifacts: { default: artifact, [platform]: artifact } }));
    const restricted = join(root, "restricted");
    await main(["--source", feed, "--dir", restricted]);
    assert.equal(JSON.parse(await readFile(join(restricted, "manifest.json"), "utf8")).platform, platform);
  } finally { await rm(root, { recursive: true, force: true }); }
});
