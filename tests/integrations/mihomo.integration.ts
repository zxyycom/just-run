import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 作者端只提供 tgz。消费方使用独立的 JR_HOME、pnpm 存储和无外部依赖的模拟管道。
await using lab = await mkdtempDisposable(join(tmpdir(), "mihomo-"));
const at = (file: string) => join(lab.path, file);
const root = resolve(import.meta.dirname, "../..");
const cli = join(root, "src/cli.ts");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GOMAXPROCS: "2",
  JR_INVOKED_AS: "global-jr", JR_HOME: at("home"), HOME: lab.path, USERPROFILE: lab.path,
  TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
};
function node(cwd: string, args: string[], mode = "") {
  const result = spawnSync(process.execPath, args, {
    cwd, env: { ...env, SAMPLE: mode }, windowsHide: true, timeout: 90000, encoding: "utf8", stdio: "pipe",
  });
  assert.doesNotMatch(result.stdout + result.stderr, /Fixture/);
  if (result.error) throw result.error;
  if (result.status !== 0) throw Object.assign(Error(result.stderr || result.stdout), result);
  return result.stdout.trim();
}
const archive = at("mihomo.tgz");
const pkg = JSON.parse(node(join(root, "plugins/mihomo"), [cli, "pack", archive]));
const app = at("app");
await mkdir(app);
await writeFile(at("app/package.json"), '{"private":true,"name":"threshold","version":"1.0.0"}');
await writeFile(at("app/jr.yaml"), "plugins: {monitor: {package: '@just-run/mihomo'}}");
await writeFile(at("app/summary.yaml"), "run: {$monitor.mihomoSummary: {}}");
await writeFile(at("app/invalid.yaml"), "run: {$monitor.mihomoSummary: {address: FixtureInput}}");
node(app, [cli, "add", archive, "--project", "."]);
for (const file of ["mihomo-fixture.ts", "mihomo-offline.mjs"]) {
  await copyFile(join(import.meta.dirname, file), at(file));
}
const invoke = (mode: string, ...args: string[]) => node(app, ["--import", "../mihomo-offline.mjs", cli, ...args], mode);
const info = invoke("none", "plugin", "info", "mihomoSummary", "--kind", "action", "--alias", "monitor", "--project", ".");
assert.match(info, /mihomoSummary/);
invoke("none", "preview", "summary.yaml");
assert.throws(() => invoke("none", "run", "invalid.yaml"), { status: 1, stderr: /schema/ });
assert.throws(() => invoke("denied", "run", "summary.yaml"), (error: unknown) => {
  const { status, stderr, stdout } = error as { status: number; stderr: string; stdout: string };
  assert.equal(status, 1);
  assert.match(stderr, /MIHOMO_DENIED/);
  assert.doesNotMatch(stderr + stdout, /Fixture/);
  return true;
});
const [{ result }] = JSON.parse(invoke("summary", "run", "summary.yaml"));
assert.equal(result.connectionCount >= 2, true);
assert.equal(result.downloadTotal, null);

const plain = at("plain");
const installed = at("plain/node_modules/@just-run/mihomo");
await mkdir(installed, { recursive: true });
execFileSync("tar", ["-xf", archive, "--strip-components=1", "-C", installed], { env, windowsHide: true });
await copyFile(join(import.meta.dirname, "mihomo-consumer.mts"), at("plain/sample.mts"));
node(plain, [join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--strict", "--noEmit",
  "--target", "es2024", "--module", "NodeNext", "sample.mts"]);
node(plain, ["--import", "../mihomo-offline.mjs", "sample.mts"], "plain");
for (const path of [installed, at("app/node_modules/@just-run/mihomo")]) {
  const manifest = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.version, pkg.version);
}
console.log(pkg.name, pkg.version, "JR threshold + standalone Node types and frames OK");
