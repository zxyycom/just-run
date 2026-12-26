import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, mkdtempDisposable, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import manifest from "../../plugins/settings/package.json" with { type: "json" };
import { build } from "../../plugins/build/index.ts";
import { settingsPackage } from "../../scripts/pack-settings.ts";

test("随版 Settings 包可由 Node 和 TypeScript 消费，也可构建独立命令", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-settings-node-"));
  const cwd = join(lab.path, "author");
  const modules = join(cwd, "node_modules");
  const files = await settingsPackage("1.2.3");
  const published = JSON.parse(files["packages/settings/package.json"].content);
  assert.equal(published.name, "@just-run/settings");
  assert.equal(published.version, "1.2.3");
  const { ajv, yaml } = manifest.dependencies;
  assert.deepEqual(published.dependencies, { ajv, yaml });

  const packageDir = join(modules, published.name);
  for (const [name, { content }] of Object.entries(files)) {
    assert.ok(name.startsWith("packages/settings/"));
    const file = join(packageDir, name.slice("packages/settings/".length));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  const dynamic = await settingsPackage("1.2.3", "settings-requests");
  const metadata = JSON.parse(dynamic["packages/settings-requests/package.json"].content);
  assert.equal(metadata.name, "@just-run/settings-requests");
  assert.deepEqual(metadata.dependencies, { ajv, yaml });
  const dynamicDir = join(modules, metadata.name);
  for (const [name, { content }] of Object.entries(dynamic)) {
    assert.ok(name.startsWith("packages/settings-requests/"));
    const file = join(dynamicDir, name.slice("packages/settings-requests/".length));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  // 第二份独立制品模拟同一进程中不同打包产物的运行时。
  await cp(dynamicDir, join(modules, "@just-run/settings-copy"), { recursive: true });
  // 复用已安装的运行依赖，直接消费和下游构建使用同一份生成的包。
  const dependencies = Object.keys(published.dependencies);
  for (const name of dependencies) {
    const source = dirname(fileURLToPath(import.meta.resolve(name + "/package.json")));
    const target = join(modules, name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(source, target, "junction");
  }
  const home = join(lab.path, "home");
  const config = join(home, ".config/jr/settings/fixture");
  await mkdir(config, { recursive: true });
  await writeFile(join(config, "settings.yaml"), "quality: 67\n");

  const env = { HOME: home, USERPROFILE: home, JR_HOME: join(lab.path, "jr"), SystemRoot: process.env.SystemRoot };
  await mkdir(env.JR_HOME);
  await writeFile(join(env.JR_HOME, "jr.yaml"), `exports:
  actions:
    defaults: ./policy.mjs
    double: ./policy.mjs#double
    recursive: ./policy.mjs#recursive
`);
  await writeFile(join(env.JR_HOME, "policy.mjs"), `export default () => ({format: "webp"});
export const double = n => n * 2;
export const depth = {};
export const recursive = () => depth.read();
`);
  await writeFile(join(dirname(config), ".providers.yaml"), `providers:
  calculate:
    use: action
    with: {action: double}
    allow: [{plugin: fixture, profile: default, field: transform}]
`);
  await mkdir(join(config, "settings.jr"));
  await writeFile(join(config, "settings.jr/format.yaml"), "provides: [format]\nrun: {$defaults: {}}\n");
  const depthDir = join(dirname(config), "depth-fixture/settings.jr");
  await mkdir(depthDir, { recursive: true });
  await writeFile(join(depthDir, "depth.yaml"), "provides: [depth]\nload: each\nrun: {$recursive: {}}\n");
  const consumer = "settings-consumer.mts";
  const entry = "settings-command.mts";
  for (const file of [consumer, entry]) await copyFile(join(import.meta.dirname, file), join(cwd, file));
  execFileSync(process.execPath, [consumer], { cwd, env, timeout: 15_000 });

  const tsc = join(dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))), "bin/tsc");
  function check(...args: string[]) {
    execFileSync(process.execPath, [
      tsc, "--ignoreConfig", "--noEmit", "--strict", "--module", "NodeNext", "--target", "ES2024", ...args,
    ], { cwd, env, timeout: 15_000, stdio: "inherit" });
  }
  // 只提供包声明的运行依赖，不借用作者的 Node 类型。
  await writeFile(join(cwd, "standalone.mts"), [
    'import { createSettings } from "@just-run/settings";',
    'const schema = createSettings({ id: "fixture", fields: { quality: 80 } }).schema("user");',
    'const kind: string = schema.type;',
    '// @ts-expect-error type 不能退化为 any。',
    'schema.type.toFixed();',
  ].join("\n"));
  check("standalone.mts");
  const typeRoots = fileURLToPath(new URL("../../node_modules/@types", import.meta.url));
  check("--allowImportingTsExtensions", "--types", "node", "--typeRoots", typeRoots, consumer);

  const project = join(cwd, "jr.yaml");
  const out = join(lab.path, "dist");
  await writeFile(project, JSON.stringify({ exports: { cli: { read: { call: "./" + entry } } } }));
  await build({ file: project, args: [out] });
  await rename(cwd, join(lab.path, "retired-author"));
  const result = execFileSync(process.execPath, ["read.mjs"], { cwd: out, env, encoding: "utf8", timeout: 15_000 });
  assert.deepEqual(JSON.parse(result), { quality: 67, source: "user", format: "webp" });
});
