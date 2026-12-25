// node tests/distribution/release-assets.integration.ts <附件目录> <精确版本>
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { access, copyFile, mkdir, mkdtempDisposable, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deliveryPath } from "../../plugins/delivery/archive.ts";
import { readDocument } from "../../src/config.ts";
import { readDescription } from "../../src/descriptions.ts";
import { exactVersion, releaseMetadata } from "../../src/install-release.ts";

const [directory, version, ...extra] = process.argv.slice(2);
assert(directory?.trim() && exactVersion(version) && extra.length === 0,
  "用法：node tests/distribution/release-assets.integration.ts <附件目录> <精确版本>");
const assets = resolve(directory);
const cli = "just-run.min.mjs";
const zip = join(assets, `just-run-${version}.zip`);
const standalone = join(assets, cli);
const run = promisify(execFile);
const digest = async (file: string) => hash("sha256", await readFile(file));
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-release-assets-"));
const feed = join(lab.path, "feed");
const installed = join(lab.path, "installed");
const offline = join(lab.path, "offline");
const env = { PATH: "", HOME: lab.path, USERPROFILE: lab.path, TMPDIR: lab.path, TMP: lab.path, TEMP: lab.path,
  JR_HOME: join(lab.path, "home"), JR_INVOKED_AS: "global-jr" };

async function node(entry: string, ...args: string[]) {
  return (await run(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd: lab.path, env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  })).stdout;
}

async function isolated(file: string, folder: string) {
  const dir = join(lab.path, folder);
  await mkdir(dir);
  const entry = join(dir, file);
  await copyFile(join(assets, file), entry);
  return entry;
}

const release = join(feed, version);
const source = join(feed, "jr.yaml");

async function checkFeed() {
  // 只展开本批发行源的顶层清单与版本目录，实验不读取用户的解压选项。
  const unzip = (args: string[]) => run("unzip", args, {
    cwd: lab.path, env: { PATH: process.env.PATH }, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
  });
  const listing = (await unzip(["-Z", "-1", zip])).stdout.trimEnd().split("\n");
  for (const name of listing) {
    assert(name === "jr.yaml" || name.startsWith(version + "/") && deliveryPath(name.replace(/\/$/, "")), "ZIP 路径不符：" + name);
  }
  await mkdir(feed);
  await unzip(["-q", zip, "-d", feed]);
  const index = await readDocument(source);
  assert.partialDeepStrictEqual(index, { versions: { [version]: "./" + version + "/jr.yaml" } });
  const file = join(release, "jr.yaml");
  const { pin } = releaseMetadata(await readDocument(file), file);
  const { artifacts } = pin;
  assert.partialDeepStrictEqual(pin, { name: "just-run", version });
  const root = releaseMetadata(index, source).pin;
  assert.partialDeepStrictEqual(root, { name: "just-run", version });
  const files = Object.keys(artifacts).sort();
  assert.deepEqual(Object.keys(root.artifacts).sort(), files, "两份发行清单的文件集合不符");
  assert.deepEqual(listing.filter(path => !path.endsWith("/")).sort(),
    ["jr.yaml", version + "/jr.yaml", ...files.map(path => version + "/" + path)].sort(), "ZIP 与发行清单的文件集合不符");
  for (const path of files) {
    const sha256 = await digest(join(release, path));
    assert.deepEqual(artifacts[path], { url: "./" + path, sha256 }, path + "：版本清单地址或摘要不符");
    assert.deepEqual(root.artifacts[path], { url: "./" + version + "/" + path, sha256 }, path + "：顶层清单地址或摘要不符");
  }
  return { artifacts, files };
}

const { artifacts, files } = await checkFeed();
assert.equal(await digest(standalone), artifacts[cli].sha256, "独立入口与发行源不一致");
assert.partialDeepStrictEqual(await readDescription(standalone, "global-jr", []), { project: "just-run", version });

// 两种安装必须交付同一批受管文件。另查必备资源，防止两者同步漏交。
for (const path of ["README.md", "install.mjs", "packages/settings/index.mjs", "plugins/settings/index.mjs",
  "plugins/events/actions.mjs", "plugins/time/index.mjs", "plugins/tool-actions.mjs"]) {
  assert(Object.hasOwn(artifacts, path), "发行源缺少 " + path);
}
assert.partialDeepStrictEqual(await readDocument(join(release, "packages/settings/package.json")), { name: "@just-run/settings", version });
for (const [path, name] of [["plugins/events", "jr-events"], ["plugins/time", "jr-time"], ["plugins/build", "jr-builder"],
  ["plugins/just-run/project", "jr-package"], ["plugins/just-run/service", "jr-service"]]) {
  assert.partialDeepStrictEqual(await readDocument(join(release, path, "jr.yaml")), { name, version }, path + " 版本或身份不符");
}

async function checkInstallation(dir: string) {
  const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  assert.deepEqual(manifest.identity, { kind: "jr", name: "just-run", version }, dir + " 安装身份不符");
  assert.equal(manifest.platform, "any", dir + "：JR 候选须可跨平台安装");
  assert.deepEqual(Object.keys(manifest.files).filter(path => manifest.files[path].type !== "directory").sort(), files,
    dir + "：受管文件集合与发行源不符");
  for (const path of files) {
    const expected = artifacts[path].sha256;
    assert.equal(manifest.files[path].hash, expected, dir + "：" + path + " 受管摘要不符");
    assert.equal(await digest(join(dir, path)), expected, dir + "：" + path + " 与发行源不一致");
  }
  assert.match(await node(join(dir, cli), "settings", "--help"), /settings/);
  return manifest;
}

const singleEntry = await isolated(cli, "single");
assert.match(await node(singleEntry, "--help"), /Just Run/);
assert.match(await node(singleEntry, "skill"), /Just Run/);
const installer = join(release, "install.mjs");
await node(installer, "--source", source, "--dir", installed);
const old = await checkInstallation(installed);
const singleArchive = await isolated("just-run.install.mjs", "package-only");
await node(singleArchive, "--dir", offline);
await checkInstallation(offline);
const probe = join(lab.path, "probe");
await mkdir(probe);
await writeFile(join(probe, "jr.yaml"), JSON.stringify({ plugins: { events: join(offline, "plugins/events/jr.yaml") } }));
assert.partialDeepStrictEqual(JSON.parse(await node(join(offline, cli), "plugin", "info", "--project", probe, "events.subscribe")),
  { project: "jr-events", version, name: "events.subscribe" });

// 旧入口与候选内容不同，不能只更新版本清单就通过升级验收。
const manifestFile = join(installed, "manifest.json");
const entry = join(installed, cli);
const retired = join(installed, "retired.txt");
const user = join(installed, "user.txt");
old.identity.version = "0.0.0-synthetic";
await writeFile(entry, "// synthetic old entry\n" + await readFile(entry, "utf8"));
old.files[cli].hash = await digest(entry);
await writeFile(retired, "old managed file");
old.files["retired.txt"] = { type: "file", hash: await digest(retired), mode: (await stat(retired)).mode & 0o777 };
const before = JSON.stringify(old);
await writeFile(manifestFile, before);
await writeFile(user, "preserve user data");

await writeFile(join(release, cli), "damaged candidate");
await assert.rejects(node(installer, "--source", source, "--dir", installed, "--upgrade"),
  { stderr: /just-run\.min\.mjs.*SHA-256.*摘要不符/ });
assert.equal(await readFile(manifestFile, "utf8"), before);
assert.equal(await digest(entry), old.files[cli].hash);
assert.equal(await readFile(retired, "utf8"), "old managed file");
assert.equal(await readFile(user, "utf8"), "preserve user data");
assert.match(await node(entry, "--help"), /Just Run/);

// 不修复损坏的发行源，直接用已验收的离线包重试。
await node(singleArchive, "--dir", installed, "--upgrade");
await checkInstallation(installed);
assert.equal(await readFile(user, "utf8"), "preserve user data");
await assert.rejects(access(retired), { code: "ENOENT" });
console.log(`发行附件 ${version}：独立入口、发行源与单包安装、同版资源和受管升级通过`);
