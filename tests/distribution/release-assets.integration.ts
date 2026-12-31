// node tests/distribution/release-assets.integration.ts <附件目录> <精确版本>
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { access, copyFile, mkdir, mkdtempDisposable, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deliveryPath } from "../../plugins/delivery/archive.ts";
import { verifyInstallation } from "../../plugins/delivery/managed.ts";
import { fileSha256 } from "../../plugins/paths/fingerprint.ts";
import { readDocument, readJson } from "../../plugins/dsl/document.ts";
import { readDescription } from "../../plugins/declarations/artifact.ts";
import { exactVersion, releaseMetadata } from "../../plugins/sources/release.ts";
import { object } from "../../plugins/contracts/model.ts";
import { checksums } from "../../plugins/build/release.ts";
import { readPackedManifest } from "../../plugins/pnpm/pnpm.ts";
import settings from "../../plugins/settings/package.json" with { type: "json" };
import objectStore from "../../plugins/extensions/object-store/package.json" with { type: "json" };
import metrics from "../../plugins/extensions/metrics/package.json" with { type: "json" };

const [directory, version, ...extra] = process.argv.slice(2);
assert(directory?.trim() && exactVersion(version) && extra.length === 0,
  "用法：node tests/distribution/release-assets.integration.ts <附件目录> <精确版本>");
const assets = resolve(directory);
const cli = "just-run.min.mjs";
const installerName = "just-run.install.mjs";
const zipName = `just-run-${version}.zip`;
const zip = join(assets, zipName);
assert.equal(settings.version, version, "Settings 必须与 JR 同版");
const { ajv, yaml } = settings.dependencies;
assert(exactVersion(ajv) && exactVersion(yaml), "Settings 的 ajv、yaml 必须为外置精确版本");
const modules = Object.entries({
  settings: version, "object-store-access": objectStore.version, metrics: metrics.version,
}).map(([id, version]) => {
  assert(exactVersion(version), id + "：需要精确包版本");
  return { id, version, file: `just-run-${id}-${version}.tgz` };
});
const expected = [zipName, cli, installerName, ...modules.map(item => item.file)];
assert.deepEqual((await readdir(assets)).sort(), [...expected, "SHA256SUMS.txt"].sort(), "发行附件集合不符");
await checksums({ dir: assets, files: expected, verify: true });
const run = promisify(execFile);
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-release-assets-"));
const feed = join(lab.path, "feed");
const installed = join(lab.path, "installed");
const offline = join(lab.path, "offline");

async function node(entry: string, ...args: string[]) {
  // 每次从空目录、空用户环境启动，不能借用上一次安装留下的绑定或缓存。
  await using work = await mkdtempDisposable(join(lab.path, "run-"));
  const cwd = work.path;
  const env = { PATH: "", SystemRoot: process.env.SystemRoot, HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd, TMP: cwd, TEMP: cwd,
    JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "global-jr" };
  return (await run(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd, env, timeout: 60_000, maxBuffer: 8 * 1024 * 1024,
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
  const listing = (await unzip(["-Z", "-1", zip])).stdout.replace(/\r?\n$/, "").split(/\r?\n/);
  const seen = new Set<string>();
  for (const name of listing) {
    assert(name === "jr.yaml" || name.startsWith(version + "/") && deliveryPath(name.replace(/\/$/, "")), "ZIP 路径不符：" + name);
    assert(!seen.has(name), "ZIP 重复条目：" + name);
    seen.add(name);
  }
  await mkdir(feed);
  await unzip(["-q", zip, "-d", feed]);
  const index = await readDocument(source);
  assert(object(index));
  assert.deepEqual(index.versions, { [version]: "./" + version + "/jr.yaml" }, "发行索引必须只指向本批版本");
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
    const sha256 = await fileSha256(join(release, path));
    assert.deepEqual(artifacts[path], { url: "./" + path, sha256 }, path + "：版本清单地址或摘要不符");
    assert.deepEqual(root.artifacts[path], { url: "./" + version + "/" + path, sha256 }, path + "：顶层清单地址或摘要不符");
  }
  return { artifacts, files };
}

// 读实际归档，不重建、不安装，也不把包内路径解压到磁盘。
async function checkModule({ id, file, version }: typeof modules[number],
  { artifacts, files }: Awaited<ReturnType<typeof checkFeed>>) {
  const archive = join(assets, file);
  const manifest = await readPackedManifest(archive);
  assert(object(manifest) && object(manifest.exports), file + "：缺少包清单或导出");
  assert.partialDeepStrictEqual(manifest, { name: "@just-run/" + id, version, type: "module" }, file);
  assert.deepEqual(manifest.dependencies ?? {}, id === "settings" ? { ajv, yaml } : {}, file + "：运行依赖不符");
  for (const key of ["optionalDependencies", "devDependencies", "peerDependencies", "scripts"]) {
    assert.deepEqual(manifest[key] ?? {}, {}, file + "：意外的 " + key);
  }
  const entries = id === "settings" ? [".", "./explicit", "./layers", "./schema"] : ["."];
  assert.deepEqual(Object.keys(manifest.exports).sort(), entries, file + "：公开入口不符");
  const required = new Set(["package.json"]);
  for (const entry of entries) {
    const target: unknown = manifest.exports[entry];
    assert(object(target) && typeof target.import === "string" && typeof target.types === "string", file + "：" + entry);
    assert.deepEqual(Object.keys(target).sort(), ["import", "types"], file + "：入口条件不符 " + entry);
    assert.match(target.import, /^\.\/.+\.mjs$/);
    assert.match(target.types, /^\.\/.+\.d\.m?ts$/);
    required.add(target.import.slice(2));
    required.add(target.types.slice(2));
    if (entry === ".") assert.partialDeepStrictEqual(manifest, { main: target.import, types: target.types });
  }
  const bundled = "packages/settings/";
  const store = resolve(import.meta.dirname, "../../plugins/extensions/object-store");
  if (id === "settings") {
    // pnpm 会重排包清单；实现和声明须与发行源逐字节一致。
    assert.deepEqual(manifest, await readJson(join(release, bundled, "package.json")));
    for (const path of files) if (path.startsWith(bundled)) required.add(path.slice(bundled.length));
  }
  if (id === "object-store-access") {
    assert.match(String(manifest.main), /^\.\/[^/]+\.mjs$/, "入口须与 index 目录同级");
    const sql = (await readdir(join(store, "index"))).filter(name => name.endsWith(".sql"));
    for (const file of ["schema.sql", "hit.sql", "remember.sql", "prune.sql"]) {
      assert(sql.includes(file), "对象索引缺少 " + file);
    }
    for (const name of sql) required.add("index/" + name);
  }
  const tar = (args: string[]) => run("tar", args, {
    cwd: lab.path, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    timeout: 15_000, maxBuffer: 8 * 1024 * 1024, encoding: "buffer",
  });
  const listing = (await tar(["-tzf", archive])).stdout.toString().trimEnd().split(/\r?\n/);
  const seen = new Set<string>();
  for (const name of listing) {
    assert(name.startsWith("package/") && deliveryPath(name) && !seen.has(name), file + "：非法或重复条目 " + name);
    seen.add(name);
    const path = name.slice("package/".length);
    if (id === "object-store-access") assert(!/(?:^|\/)defaults\./.test(path), file + "：不能包含 defaults");
    const needed = required.delete(path);
    assert(needed || id !== "settings" && (/^types\/.+\.d\.m?ts$/.test(path) || path === "README.md"),
      file + "：意外的包内容 " + path);
    if (path === "package.json") continue;
    const { stdout } = await tar(["-xOzf", archive, name]);
    assert(stdout.length, file + "：缺少普通文件内容 " + path);
    if (id === "settings") assert.equal(hash("sha256", stdout), artifacts[bundled + path].sha256, file + "：" + path);
    if (path.startsWith("index/")) assert.equal(hash("sha256", stdout), await fileSha256(join(store, path)), file + "：" + path);
  }
  assert.deepEqual([...required], [], file + "：归档缺件");
}

// 先试单文件和离线包，此时既未展开 ZIP，也没有可复用的发行源安装。
const singleEntry = await isolated(cli, "single");
assert.partialDeepStrictEqual(await readDescription(singleEntry, "global-jr", []), { provider: "just-run", version });
assert.match(await node(singleEntry, "--help"), /Just Run/);
assert.match(await node(singleEntry, "skill"), /^name: just-run$/m);
const singleArchive = await isolated(installerName, "package-only");
await node(singleArchive, "--dir", offline);

const batch = await checkFeed();
const { artifacts, files } = batch;
assert.equal(await fileSha256(singleEntry), artifacts[cli].sha256, "独立入口与发行源不一致");

// 两种安装必须交付同一批受管文件。另查必备资源，防止两者同步漏交。
for (const path of ["README.md", "install.mjs", "packages/settings/index.mjs", "plugins/settings/index.mjs",
  "packages/runtime/README.md", "packages/runtime/examples/count.mjs", "packages/runtime/examples/count.ts",
  "plugins/events/actions.mjs", "plugins/time/time.mjs", "plugins/tool-actions.mjs"]) {
  assert(Object.hasOwn(artifacts, path), "发行源缺少 " + path);
}
assert.deepEqual(await readJson(join(release, "packages/bundled.json")), ["settings"]);
for (const item of modules) await checkModule(item, batch);
const service = "plugins/just-run/service";
for (const [path, name] of [["plugins/events", "jr-events"], ["plugins/time", "jr-time"], ["plugins/build", "jr-builder"],
  ["plugins/just-run/project", "jr-package"], [service, "jr-service"]]) {
  assert.partialDeepStrictEqual(await readDocument(join(release, path, "jr.yaml")), { name, version }, path + " 版本或身份不符");
}

// 两个示例脱离仓库后都应绑定发行版中的服务客户端。
for (const path of ["examples/service/jr.yaml", "examples/service/reader/jr.yaml"]) {
  const example = await readDocument(join(release, path));
  assert(object(example) && object(example.plugins) && typeof example.plugins.svc === "string");
  assert.equal(resolve(release, path, "..", example.plugins.svc), join(release, service, "jr.yaml"));
}

async function checkInstallation(dir: string) {
  const manifest = await readJson(join(dir, "manifest.json"));
  assert(object(manifest) && object(manifest.identity) && object(manifest.files), dir + " 安装清单格式不符");
  const { identity, files: managed } = manifest;
  assert.deepEqual(identity, { kind: "jr", name: "just-run", version }, dir + " 安装身份不符");
  assert.partialDeepStrictEqual(manifest, { format: 2, platform: "any" }, dir + "：JR 候选须可跨平台安装");
  const paths: string[] = [];
  for (const [path, item] of Object.entries(managed)) {
    assert(object(item), dir + "：受管条目无效 " + path);
    if (item.type === "directory") continue;
    paths.push(path);
    assert(Object.hasOwn(artifacts, path), dir + "：发行源未声明 " + path);
    const expected = artifacts[path].sha256;
    assert.partialDeepStrictEqual(item, { type: "file", hash: expected }, dir + "：" + path + " 受管摘要不符");
    assert.equal(await fileSha256(join(dir, path)), expected, dir + "：" + path + " 与发行源不一致");
  }
  assert.deepEqual(paths.sort(), files, dir + "：受管文件集合与发行源不符");
  assert.match(await node(join(dir, cli), "settings", "--help"), /global-jr settings\b/);
  return { ...manifest, identity, files: managed };
}

const installer = join(release, "install.mjs");
await node(installer, "--source", source, "--dir", installed);
const old = await checkInstallation(installed);
await checkInstallation(offline);
const probe = join(lab.path, "probe");
await mkdir(probe);
await writeFile(join(probe, "jr.yaml"), JSON.stringify({ plugins: { events: join(offline, "plugins/events/jr.yaml") } }));
assert.partialDeepStrictEqual(JSON.parse(await node(join(offline, cli), "show", "--in", probe, "subscribe", "--from", "events")),
  { provider: "jr-events", version, name: "events.subscribe" });

// 旧入口与候选内容不同，不能只更新版本清单就通过升级验收。
const manifestFile = join(installed, "manifest.json");
const entry = join(installed, cli);
const retired = join(installed, "retired.txt");
const user = join(installed, "user.txt");
old.identity.version = "0.0.0-synthetic";
await writeFile(entry, "// synthetic old entry\n" + await readFile(entry, "utf8"));
assert(object(old.files[cli]));
old.files[cli].hash = await fileSha256(entry);
await writeFile(retired, "old managed file");
old.files["retired.txt"] = { type: "file", hash: await fileSha256(retired), mode: (await stat(retired)).mode & 0o777 };
const before = JSON.stringify(old);
await writeFile(manifestFile, before);
await writeFile(user, "preserve user data");

await writeFile(join(release, cli), "damaged candidate");
await assert.rejects(node(installer, "--source", source, "--dir", installed, "--upgrade"),
  { stderr: /just-run\.min\.mjs.*SHA-256.*摘要不符/ });
assert.equal(await readFile(manifestFile, "utf8"), before);
assert.deepEqual(await verifyInstallation(installed), old.identity, "升级失败后旧版受管内容不完整");
assert.equal(await readFile(user, "utf8"), "preserve user data");
assert.match(await node(entry, "--help"), /Just Run/);

// 不修复损坏的发行源，直接用已验收的离线包重试。
await node(singleArchive, "--dir", installed, "--upgrade");
await checkInstallation(installed);
assert.equal(await readFile(user, "utf8"), "preserve user data");
await assert.rejects(access(retired), { code: "ENOENT" });
console.log(`发行附件 ${version}：独立入口、发行源与单包安装、三个 Node 包、同版资源和受管升级通过`);
