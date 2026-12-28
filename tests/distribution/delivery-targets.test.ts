import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdtemp, mkdir, mkdtempDisposable, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { extractDelivery, writeArchive } from "../../plugins/delivery/archive.ts";
import { main } from "../../plugins/delivery/install.ts";
import { verifyInstallation } from "../../plugins/delivery/managed.ts";
import { checkPackageTarget, portableFile } from "../../plugins/delivery/targets.ts";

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
    ["jr/pnpm-lock.yaml", "packages: {tool: {os: [linux]}}"],
    ["project/node_modules/tool/package.json", JSON.stringify({ os: [process.platform] })],
    ["project/package.json", '{"os":["other"],"os":[]}'],
    ["project/docs/helper.cjs", "MZ"],
    ["project/node_modules/tool/package.json", '{"libc":["musl"]}'],
    ["project/pnpm-lock.yaml", "packages:\n  example@1.0.0:\n    cpu: [x64]\n"],
    ["project/pnpm-lock.yaml", "packages: {}\nsnapshots:\n  example@1.0.0:\n    requiresBuild: true\n"],
    ["project/.jr-releases/a/.dependencies/b/release.json", '{"platform":"linux-x64"}'],
    ["project/.jr-releases/a/jr.yaml", "deliveryPortable: false"],
  ]) assert.equal(portableFile(path, Buffer.from(data)), false, path);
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
