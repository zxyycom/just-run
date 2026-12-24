// node tests/distribution/project-delivery.integration.ts <完整 JR 构建目录>
// 单机双目录演练：打包端需 pnpm 11.9.0 和锁定包的本地存储；接收端以空 PATH 运行指定的 Node。
import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { hash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loopback } from "../support/loopback.ts";

const exec = promisify(execFile);
const dist = resolve(process.argv[2] ?? "dist");
await using temp = await mkdtempDisposable(join(tmpdir(), "jr-delivery-"));
const base = await realpath(temp.path);
const author = join(base, "author");
const outside = join(base, "different-project");
const archive = join(base, "app.install.mjs");
const installA = join(base, "first site");
const packHome = join(base, "pack-home");
const packTemp = join(packHome, "temp");
await mkdir(packTemp, { recursive: true });
const packEnv = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: packHome, USERPROFILE: packHome, JR_HOME: join(packHome, ".jr"),
  TMPDIR: packTemp, TEMP: packTemp, TMP: packTemp,
  XDG_CACHE_HOME: join(packHome, "cache"), XDG_CONFIG_HOME: join(packHome, "config"),
  XDG_DATA_HOME: join(packHome, "data"),
  JR_INVOKED_AS: "global-jr", pnpm_config_offline: "true",
  pnpm_config_store_dir: process.env.pnpm_config_store_dir,
};

async function receiver(name: string, root: string) {
  const home = join(base, name + "-home");
  const scratch = join(home, "temp");
  await mkdir(scratch, { recursive: true });
  return {
    root, env: {
      HOME: home, USERPROFILE: home, JR_HOME: join(home, "foreign"), PATH: "",
      TMPDIR: scratch, TEMP: scratch, TMP: scratch, SystemRoot: process.env.SystemRoot,
    },
  };
}
const a = await receiver("a", join(base, "relocated 甲"));
const b = await receiver("b", join(base, "second"));
const ports = new Set<number>();
while (ports.size < 3) ports.add(Number((await loopback()).split(":")[1]));
const [oldDefault, override, newDefault] = ports;
const words = "apple: 苹果\n";
const wordDigest = hash("sha256", words);
const projectManifest = join(author, "jr.yaml");
const action = join(author, "action.mjs");
const service = join(author, "service.yaml");
const request = join(outside, "query.yaml");
const probe = join(outside, "probe.yaml");

await mkdir(author);
await mkdir(outside);
await writeFile(join(outside, "jr.yaml"), "exports: {actions: {translate: ./wrong.mjs}}\n");
await writeFile(join(outside, "wrong.mjs"), "export default () => 'wrong';");
await writeFile(join(outside, "words.yaml"), "apple: wrong\n");
await writeFile(request, "run: {$translate: apple}\n");
await writeFile(probe, "run: {$translate: probe}\n");
await writeFile(projectManifest, `name: dictionary
version: 1.0.0
defaultService: lookup
resources: [./words.yaml]
exports:
  services:
    lookup: {actions: [translate]}
  actions:
    translate: {module: ./action.mjs, schema: {type: string}}
`);
await writeFile(join(author, "words.yaml"), words);
const actionSource = (version: string) => `
import { hash } from "node:crypto";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
const words = readFileSync(new URL("words.yaml", import.meta.url), "utf8");
const digest = hash("sha256", words);
const dictionary = parse(words);
const implementation = ${JSON.stringify(version)};
export default word => {
  if (word === "probe") return { yaml: import.meta.resolve("yaml"), digest, implementation };
  const file = join(process.env.JR_APP_DATA, "count");
  const count = existsSync(file) ? Number(readFileSync(file)) + 1 : 1;
  writeFileSync(file, String(count));
  return { translation: dictionary[word], count, digest, implementation };
};
`;
await writeFile(action, actionSource("1.0.0"));
await writeFile(service, `listen: 127.0.0.1:${oldDefault}\nsite: [port, data]\n`);
await writeFile(join(author, "package.json"), JSON.stringify({
  name: "dictionary", version: "1.0.0", type: "module", dependencies: { yaml: "2.8.2" },
}));
// 复用仓库锁中的 yaml 制品；空用户目录无需先从元数据镜像解析版本。
const lockText = `lockfileVersion: '9.0'
settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false
importers:
  .:
    dependencies:
      yaml: {specifier: 2.8.2, version: 2.8.2}
packages:
  yaml@2.8.2:
    resolution: {integrity: sha512-mplynKqc1C2hTVYxd0PU2xQAc22TI1vShAYGksCCfxbn/dFwnHTNi1bvYsBTkhdUNtGIf5xNOg938rrSSYvS9A==}
    engines: {node: '>= 14.6'}
    hasBin: true
snapshots:
  yaml@2.8.2: {}
`;
await writeFile(join(author, "pnpm-lock.yaml"), lockText);

async function pack(out: string) {
  await exec(process.execPath, [join(dist, "just-run.min.mjs"), "bundle", out, "--jr", dist,
    "--project", author, "--config", "service.yaml"], { cwd: base, env: packEnv, timeout: 90000 });
}

type Receiver = Awaited<ReturnType<typeof receiver>>;
async function node(site: Receiver, entry: string, ...args: string[]) {
  return (await exec(process.execPath, [entry, ...args], { cwd: outside, env: site.env, timeout: 15000 })).stdout;
}
function start(site: Receiver, ...args: string[]) {
  return node(site, join(site.root, "start.mjs"), ...args);
}

function expectedResult(count: number) {
  return { translation: "苹果", count, digest: wordDigest, implementation: "1.0.0" };
}

async function query(site: Receiver, port: number, data: string, count: number) {
  const config = join(site.root, data, ".jr-instance/service.json");
  async function command(...args: string[]) {
    return JSON.parse(await start(site, "jr", ...args, "--config", config));
  }
  const child = fork(join(site.root, "start.mjs"), [], { cwd: outside, env: site.env, silent: true, execArgv: [] });
  const exited = once(child, "exit");
  const ready = new AbortController();
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.stdout?.resume();
  try {
    const [message] = await Promise.race([
      once(child, "message", { signal: AbortSignal.any([ready.signal, AbortSignal.timeout(15000)]) }),
      exited,
    ]);
    assert.equal(message, "ready", stderr);
    assert.equal(JSON.parse(await readFile(config, "utf8")).listen, "127.0.0.1:" + port);
    const project = join(site.root, "project/jr.yaml");
    if (count === 1) {
      const unauthorised = await fetch(`http://127.0.0.1:${port}/manage/preview-attach`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ project }), signal: AbortSignal.timeout(5000),
      });
      assert.equal(unauthorised.status, 401);
      await unauthorised.arrayBuffer();
      const { preview, attachments } = await command("service", "manage", "preview-attach", JSON.stringify({ project }));
      assert.deepEqual(attachments, []);
      assert.equal(preview.version, "1.0.0");
      assert.deepEqual(preview.actions, ["translate"]);
      await command("service", "manage", "attach", JSON.stringify({ project, revision: preview.revision }));
    } else {
      const { items } = await command("batch", "wait", "apple-1");
      assert.equal(items[0].version, "1.0.0");
      assert.deepEqual(items[0].result, expectedResult(1));
    }
    const id = "apple-" + count;
    await command("batch", "submit", "--id", id, request);
    const { items } = await command("batch", "wait", id);
    assert.equal(items[0].version, "1.0.0");
    assert.deepEqual(items[0].result, expectedResult(count));
    await command("service", "shutdown");
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    throw error;
  } finally {
    ready.abort();
    if (child.connected) child.disconnect();
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    try { await exited; } finally { clearTimeout(timer); }
  }
  assert.deepEqual(await exited, [0, null]);
}

await pack(archive);
const next = join(base, "next.install.mjs");
await writeFile(projectManifest, (await readFile(projectManifest, "utf8")).replace("1.0.0", "1.1.0"));
await writeFile(action, actionSource("1.1.0"));
await writeFile(service, `listen: 127.0.0.1:${newDefault}\nsite: [port, data]\n`);
await pack(next);
const removedSource = join(base, "moved");
await rename(author, removedSource);
const digest = hash("sha256", await readFile(archive));
await node(a, archive, "--dir", installA);
await node(b, archive, "--dir", b.root, "--port", String(override), "--data", "scratch");
assert(!existsSync(join(installA, "data")));
assert(!existsSync(join(b.root, "scratch")));
const removedArchive = join(removedSource, "used.mjs");
await rename(archive, removedArchive);
await rename(installA, a.root);
async function checkProject(site: Receiver, version: string) {
  const [{ result }] = JSON.parse(await start(site, "jr", "run", "--project", ".", probe));
  assert.equal(result.implementation, version);
  assert.equal(result.digest, wordDigest);
  assert(result.yaml.startsWith(pathToFileURL(join(site.root, "project/node_modules") + "/").href), result.yaml);
  assert.equal(await readFile(join(site.root, "project/pnpm-lock.yaml"), "utf8"), lockText);
}
const { files, platform, node: minimum } = JSON.parse(await readFile(join(a.root, "manifest.json"), "utf8"));
assert.equal(platform, process.platform + "-" + process.arch);
assert.match(minimum, /^\d+\.\d+\.\d+$/);
assert.equal(files["jr/just-run.min.mjs"].component.name, "just-run");
const yamlPackage = Object.keys(files).find(name => name.endsWith("/node_modules/yaml/package.json"));
assert(yamlPackage);
assert.deepEqual(files[yamlPackage].component, { name: "yaml", version: "2.8.2" });
await checkProject(a, "1.0.0");
const original = await start(a, "settings");
assert.deepEqual(JSON.parse(original), {
  values: { port: oldDefault, data: "data" }, sources: { port: "default", data: "default" }, site: ["port", "data"],
});
assert.deepEqual(JSON.parse(await start(b, "settings")).values, { port: override, data: "scratch" });

await query(a, oldDefault, "data", 1);
await query(b, override, "scratch", 1);
const restored = JSON.parse(await start(b, "settings", "unset", "port"));
assert.deepEqual(restored.values, { port: oldDefault, data: "scratch" });
assert.deepEqual(restored.sources, { port: "default", data: "site" });
await query(b, oldDefault, "scratch", 2);

await start(b, "settings", "set", "port", String(override));
await writeFile(join(b.root, "notes.txt"), "unmanaged");
const siteFile = join(b.root, "settings/site.json");
const beforeUpgrade = await readFile(siteFile);
await node(b, next, "--dir", b.root, "--upgrade");
await checkProject(b, "1.1.0");
assert.equal(JSON.parse(await readFile(join(b.root, "manifest.json"), "utf8")).identity.version, "1.1.0");
assert.deepEqual(await readFile(siteFile), beforeUpgrade);
assert.deepEqual(JSON.parse(await start(b, "settings")).values, { port: override, data: "scratch" });
assert.equal(await readFile(join(b.root, "notes.txt"), "utf8"), "unmanaged");
const upgraded = JSON.parse(await start(b, "settings", "unset", "port"));
assert.deepEqual(upgraded.values, { port: newDefault, data: "scratch" });
assert.deepEqual(upgraded.sources, { port: "default", data: "site" });
await query(b, newDefault, "scratch", 3);
assert.equal(await start(a, "settings"), original);
assert.equal(await readFile(join(a.root, "data/count"), "utf8"), "1");
assert.equal(await readFile(join(a.root, "project/pnpm-lock.yaml"), "utf8"), lockText);
assert.equal(hash("sha256", await readFile(removedArchive)), digest);

const resource = join(b.root, "project/words.yaml");
const renderedConfig = join(b.root, "scratch/.jr-instance/service.json");
const configBeforeFailure = await readFile(renderedConfig);
const checkpoint = join(b.root, "scratch/jobs.json");
const stateBeforeFailure = await readFile(checkpoint);
const settingsBeforeFailure = await readFile(siteFile);
async function expectRefusedStart(stderr: RegExp, settings = settingsBeforeFailure) {
  await assert.rejects(start(b), { code: 1, stderr });
  assert.deepEqual(await readFile(renderedConfig), configBeforeFailure);
  assert.deepEqual(await readFile(checkpoint), stateBeforeFailure);
  assert.deepEqual(await readFile(siteFile), settings);
}
await rm(resource);
await expectRefusedStart(/受管文件缺失: project\/words\.yaml/);
await writeFile(resource, "apple: wrong\n");
await expectRefusedStart(/受管文件已改变: project\/words\.yaml/);
await writeFile(resource, words);
const invalidSettings = Buffer.from('{"port":65536,"data":"scratch"}\n');
await writeFile(siteFile, invalidSettings);
await expectRefusedStart(/port 必须是/, invalidSettings);
await writeFile(siteFile, settingsBeforeFailure);
assert.equal(await readFile(join(b.root, "scratch/count"), "utf8"), "3");

const linkedSettings = join(b.root, "settings");
const otherSettings = join(base, "outside-settings");
await rename(linkedSettings, otherSettings);
await symlink(otherSettings, linkedSettings, "junction");
await assert.rejects(start(b, "jr", "--help"), { code: 1, stderr: /settings.*普通目录/ });
console.log("单机双目录：随包 JR、独立接入与查词、覆盖撤销、升级后从新版默认端口续计、启动前拒绝缺失/摘要不符/无效覆盖");
