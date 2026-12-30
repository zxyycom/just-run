import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { lstat, mkdir, readFile, symlink } from "node:fs/promises";
import { test } from "node:test";
import { object } from "@just-run/contracts/values";
import { readJson } from "@just-run/dsl/document";
import { extractDelivery, writeArchive } from "../../plugins/delivery/archive.ts";
import { main } from "../../plugins/delivery/install.ts";
import { installTree, verifyInstallation } from "../../plugins/delivery/managed.ts";
import { prepareNode } from "../../plugins/delivery/pnpm.ts";
import { deliveryTarget, portableFile, readTarget } from "../../plugins/delivery/targets.ts";
import { projectWorkspace } from "../support/workspace.ts";

const platform = process.platform + "-" + process.arch;
const jr = { kind: "jr" as const, name: "just-run", version: "1.0.0" };

test("运行包、原生文件和发行快照可以否决通用，普通资料不按扩展名设限", () => {
  assert.equal(portableFile("clients/python/jr_client/py.typed", Buffer.from("")), true);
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
  assert.equal(portableFile(path, Buffer.from(padding + restrictedLock), undefined, true), false);
  assert.equal(portableFile(path, Buffer.from(padding + lock.replace("requiresBuild: false", "requiresBuild: true"))), false);
  assert.equal(portableFile("jr/pnpm-lock.yaml", Buffer.from(lock.replace("9.0", "8.0"))), false);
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

test("大运行包按元数据读写和复核，超过请求预算仍要核对包限制", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = "project/lib/package.json";
  const inputs = { packages: new Set([path]), manifests: new Set<string>() };
  const identity = { kind: "app" as const, name: "app", version: "1.0.0" };
  const pkg = { name: "lib", version: "2.0.0", description: "x".repeat(overLimit), os: ["!other"] };
  const target = { ...deliveryTarget(), inputs };
  await put("stage/" + path, pkg);
  await installTree(file("stage"), file("installed"), identity, false, undefined, target);
  assert.deepEqual(await verifyInstallation(file("installed")), identity);
  assert.equal(await readFile(file("installed/" + path), "utf8"), JSON.stringify(pkg));

  await put("stage/" + path, { ...pkg, os: [process.platform, "!" + process.platform] });
  await assert.rejects(installTree(file("stage"), file("invalid"), identity, false, undefined, target),
    /lib[/\\]package\.json.*os 与当前平台/);
  await assert.rejects(lstat(file("invalid")), { code: "ENOENT" });
});

test("只有锁定默认平台且摘要有效的发行快照可通用", () => {
  const path = "project/.jr-releases/a/.dependencies/b/release.json";
  const report = { name: "tool", version: "1.0.0", platform: "default", files: { "index.mjs": hash("sha256", "") } };
  assert.equal(portableFile(path, Buffer.from(JSON.stringify(report))), true);
  assert.equal(portableFile(path, Buffer.from(JSON.stringify({ ...report, platform }))), false);
  assert.equal(portableFile(path, Buffer.from(JSON.stringify({ ...report, files: { "index.mjs": "bad" } }))), false);
});

test("链接布局使已声明的 JR 归档保留制作机限制", async t => {
  const { file, put } = await projectWorkspace(t);
  const entry = await put("tree/just-run.min.mjs", "export {}");
  await symlink("just-run.min.mjs", file("tree/alias.mjs"));
  await writeArchive(entry, file("tree"), file("bundle.mjs"), jr, { portable: true });
  await mkdir(file("stage"));
  assert.equal((await extractDelivery(file("bundle.mjs"), file("stage"))).target.platform, platform);
});

test("旧版升级到通用包后记录新要求，旧格式不能借用 any 绕过校验", async t => {
  const { file, put } = await projectWorkspace(t);
  const entry = await put("tree/just-run.min.mjs", "// jr");
  const dest = file("installed"), path = file("installed/manifest.json");
  await writeArchive(entry, file("tree"), file("old.mjs"), jr);
  await main(["--from", file("old.mjs"), "--dir", dest]);
  assert.partialDeepStrictEqual(await readJson(path), { format: 1, platform });

  await writeArchive(entry, file("tree"), file("portable.mjs"), jr, { portable: true });
  const upgrade = ["--from", file("portable.mjs"), "--dir", dest, "--upgrade"];
  await main(upgrade);
  const installed = await readJson(path);
  assert(object(installed));
  assert.partialDeepStrictEqual(installed, { format: 2, platform: "any" });
  assert.deepEqual(await verifyInstallation(dest), jr);

  assert.throws(() => readTarget({ ...installed, node: "0.0.0" }, path), /Node/);
  const invalid = { ...installed, format: 1 };
  await put("installed/manifest.json", invalid);
  await assert.rejects(verifyInstallation(dest), /平台/);
  await assert.rejects(main(upgrade), /平台/);
  assert.deepEqual(await readJson(path), invalid);
  assert.equal(await readFile(file("installed/just-run.min.mjs"), "utf8"), "// jr");
});

test("随版库不支持目标 CPU 时拒绝升级；完整但已不兼容当前 Node 的旧包可被替换", async t => {
  const { file, put } = await projectWorkspace(t);
  const stage = file("stage"), dest = file("installed");
  const pkg = "packages/lib/package.json";
  const valid = { name: "lib", version: "1.0.0", engines: { node: ">=24.18" } };
  await put("stage/" + pkg, valid);
  await installTree(stage, dest, jr, false);
  const path = file("installed/manifest.json");
  const before = await readFile(path, "utf8");
  await put("stage/" + pkg, { ...valid, cpu: ["other-arch"] });
  await assert.rejects(installTree(stage, dest, jr, true), /cpu 与当前平台/);
  assert.equal(await readFile(path, "utf8"), before);
  await verifyInstallation(dest);

  // 摘要不符先报完整性错误。模拟旧版的记录也匹配时，启动才应报告 Node 不兼容。
  const older = JSON.stringify({ ...valid, engines: { node: "<22" } });
  await put("installed/" + pkg, older);
  await assert.rejects(verifyInstallation(dest), /受管文件已改变/);
  const manifest = await readJson(path);
  assert(object(manifest) && object(manifest.files) && object(manifest.files[pkg]));
  manifest.files[pkg].hash = hash("sha256", older);
  await put("installed/manifest.json", manifest);
  await assert.rejects(verifyInstallation(dest), /engines\.node/);
  await put("stage/" + pkg, valid);
  await installTree(stage, dest, jr, true);
  assert.deepEqual(await verifyInstallation(dest), jr);
});

test("发行源按声明、随版文件和实际选版确定目标，升级冲突保留旧目录", async t => {
  const { file, put } = await projectWorkspace(t);
  const entry = "// JR\n", sample = "deliveryPortable: false\n";
  await put("just-run.min.mjs", entry);
  await put("example.yaml", sample);
  const artifact = {
    "just-run.min.mjs": { url: "./just-run.min.mjs", sha256: hash("sha256", entry) },
    "examples/jr.yaml": { url: "./example.yaml", sha256: hash("sha256", sample) },
  };
  const doc = {
    name: "just-run", version: "1.0.0", deliveryPortable: true,
    exports: { cli: { jr: "./just-run.min.mjs" } }, artifacts: { default: artifact },
  };
  const feed = await put("jr.yaml", { $merge: [doc] });
  const dest = file("installed"), path = file("installed/manifest.json");
  await main(["--source", feed, "--dir", dest]);
  const before = await readFile(path, "utf8");
  assert.partialDeepStrictEqual(await readJson(path), { format: 2, platform: "any" });
  assert.equal(await readFile(file("installed/examples/jr.yaml"), "utf8"), sample);

  const bytes = JSON.stringify({ engines: { node: "<22" } });
  await put("lib.json", bytes);
  const lib = { url: "./lib.json", sha256: hash("sha256", bytes) };
  await put("jr.yaml", { ...doc, artifacts: { default: { ...artifact, "node_modules/@example/lib/package.json": lib } } });
  await assert.rejects(main(["--source", feed, "--dir", dest, "--upgrade"]), /engines\.node/);
  assert.equal(await readFile(path, "utf8"), before);
  await verifyInstallation(dest);

  await put("helper.node", "native");
  const native = { url: "./helper.node", sha256: hash("sha256", "native") };
  await put("jr.yaml", { ...doc, artifacts: { default: { ...artifact, "helper.node": native } } });
  await main(["--source", feed, "--dir", file("native")]);
  assert.partialDeepStrictEqual(await readJson(file("native/manifest.json")), { platform });
  await put("jr.yaml", { ...doc, artifacts: { default: artifact, [platform]: artifact } });
  await main(["--source", feed, "--dir", file("specific")]);
  assert.partialDeepStrictEqual(await readJson(file("specific/manifest.json")), { platform });
});
