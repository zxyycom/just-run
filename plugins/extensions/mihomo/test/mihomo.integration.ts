import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { object } from "../../../contracts/model.ts";

// 作者端只提供 tgz。消费方使用独立的 JR_HOME、pnpm 存储和无外部依赖的模拟管道。
await using lab = await mkdtempDisposable(join(tmpdir(), "mihomo-"));
const at = (file: string) => join(lab.path, file);
const root = resolve(import.meta.dirname, "../../../..");
const cli = join(root, "plugins/launcher/main.ts");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, GOMAXPROCS: "2",
  JR_INVOKED_AS: "global-jr", JR_HOME: at("home"), HOME: lab.path, USERPROFILE: lab.path,
  TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  COREPACK_ENABLE_NETWORK: "0", pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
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
const pkg: unknown = JSON.parse(node(join(root, "plugins/extensions/mihomo"), [cli, "pack", archive]));
assert(object(pkg) && pkg.name === "@just-run/mihomo" && typeof pkg.version === "string");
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
function invoke(mode: string, ...args: string[]): unknown {
  return JSON.parse(node(app, ["--import", "../mihomo-offline.mjs", cli, ...args], mode));
}
const info = invoke("none", "plugin", "info", "mihomoSummary", "--kind", "action", "--alias", "monitor", "--project", ".");
assert(object(info));
assert.partialDeepStrictEqual(info, {
  kind: "action", name: "monitor.mihomoSummary", alias: "monitor", readOnly: true, version: pkg.version,
  schema: { type: "object", additionalProperties: false },
  resultSchema: { type: "object", additionalProperties: false },
});
const preview = invoke("none", "preview", "summary.yaml");
assert(Array.isArray(preview) && preview.length === 1 && object(preview[0]));
assert.equal(preview[0].action, info.name);
assert.deepEqual(preview[0].input, {});
assert.throws(() => invoke("none", "run", "invalid.yaml"), { status: 1, stderr: /schema/ });
assert.throws(() => invoke("denied", "run", "summary.yaml"), { status: 1, stderr: /MIHOMO_DENIED/ });
const rows = invoke("summary", "run", "summary.yaml");
assert(Array.isArray(rows) && rows.length === 1 && object(rows[0]) && object(rows[0].result));
const { observedAt, ...summary } = rows[0].result;
assert(typeof observedAt === "number" && Number.isSafeInteger(observedAt) && observedAt > 0);
assert.deepEqual(summary, { connectionCount: 2, uploadTotal: 0, downloadTotal: null });

const plain = at("plain");
const installed = at("plain/node_modules/@just-run/mihomo");
await mkdir(installed, { recursive: true });
execFileSync("tar", ["-xf", archive, "--strip-components=1", "-C", installed], { env, windowsHide: true });
await copyFile(join(import.meta.dirname, "mihomo-consumer.mts"), at("plain/sample.mts"));
node(plain, [join(root, "node_modules/typescript/bin/tsc"), "--ignoreConfig", "--strict", "--noEmit",
  "--target", "es2024", "--module", "NodeNext", "sample.mts"]);
// 限制消费进程只能读取夹具与制品，不能从作者目录补载依赖。
const standalone = ["--permission", "--allow-fs-read=" + lab.path, "--import", "../mihomo-offline.mjs"];
node(plain, [...standalone, "--input-type=module", "--eval",
  'await import("@just-run/mihomo/observe.mjs"); await import("@just-run/mihomo/measure.mjs")'], "none");
node(plain, [...standalone, "sample.mts"], "plain");
console.log(pkg.name, pkg.version, "JR summary + standalone Node types, observation and measurement OK");
