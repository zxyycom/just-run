// node tests/distribution/ignored-optional-delivery.integration.ts
// 使用 PATH 中的 pnpm 11.9.0、临时存储与合成本地包，无需 JR 构建或包源。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse, parseDocument, stringify } from "yaml";
import { extractArchive, installerMarker } from "../../plugins/delivery/archive.ts";
import { bundle } from "../../plugins/delivery/bundle.ts";
import { pnpm } from "../../plugins/pnpm/pnpm.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr-delivery-optional-"));
const root = await realpath(temp.path);
const at = (...parts: string[]) => join(root, ...parts);
const app = at("app"), jr = at("jr"), archive = at("app.install.mjs"), receiver = at("receiver");
const payload = at("payload", "package");
await Promise.all([app, jr, receiver, payload, at("home"), at("temp")].map(dir => mkdir(dir, { recursive: true })));
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: at("home"), USERPROFILE: at("home"), JR_HOME: at("jr-home"), PNPM_HOME: at("pnpm"),
  TMPDIR: at("temp"), TEMP: at("temp"), TMP: at("temp"),
  XDG_CONFIG_HOME: at("config"), XDG_CACHE_HOME: at("cache"), XDG_DATA_HOME: at("data"),
  NPM_CONFIG_USERCONFIG: devNull, PNPM_CONFIG_USERCONFIG: devNull, NODE_DISABLE_COMPILE_CACHE: "1",
  pnpm_config_store_dir: at("store"), pnpm_config_offline: "true",
};
Object.assign(process.env, env);

async function pack(path: string, name: string, { child, action, ...deps }: {
  child?: "required" | "optional"; action?: boolean;
  dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>;
} = {}) {
  await writeFile(join(payload, "package.json"), JSON.stringify({ name, version: "1.0.0", ...deps }));
  await writeFile(join(payload, "jr.yaml"), stringify({ name, plugins: child ? { local: "./nested.yaml" } : {},
    ...(action ? { exports: { actions: { value: "./index.mjs" } } } : {}) }));
  if (action) await writeFile(join(payload, "index.mjs"), "export default () => " + JSON.stringify(name) + ";\n");
  if (child) {
    const ref = child === "optional" ? { package: transitive, optional: true } : { package: transitive };
    await writeFile(join(payload, "nested.yaml"), stringify({ name: "nested", plugins: { child: ref } }));
  }
  const tar = process.platform === "win32" ? join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
  const files = ["package/package.json", "package/jr.yaml"];
  if (child) files.push("package/nested.yaml");
  if (action) files.push("package/index.mjs");
  execFileSync(tar, ["-czf", path, "-C", at("payload"), ...files], { cwd: root, env });
}
const needed = "@fixture/needed", transitive = "@fixture/transitive-drop", direct = "fixture-direct-drop";
await pack(at("needed.tgz"), needed);
const bundled = ".jr-bundled/" + hash("sha256", await readFile(at("needed.tgz"))) + ".tgz";
await mkdir(join(app, ".jr-bundled"));
await rename(at("needed.tgz"), join(app, bundled));
await pack(join(app, "parent.tgz"), "fixture-parent", {
  child: "optional", dependencies: { [needed]: "1.0.0" }, optionalDependencies: { [transitive]: "1.0.0" },
});
await pack(join(app, "extra.tgz"), "fixture-extra");
await pack(join(app, "broken.tgz"), "fixture-broken", { child: "required", optionalDependencies: { [transitive]: "1.0.0" } });
const manifest = JSON.stringify({
  name: "fixture-app", version: "1.0.0",
  dependencies: { "fixture-parent": "file:./parent.tgz", "fixture-broken": "file:./broken.tgz", [direct]: "1.0.0" },
  optionalDependencies: { [direct]: "file:./omitted.tgz", "fixture-extra": "file:./extra.tgz" },
});
const workspace = {
  ignoredOptionalDependencies: [direct, transitive, needed],
  overrides: { ["fixture-parent@1.0.0>" + needed + "@1.0.0"]: "file:./" + bundled },
};
await writeFile(join(app, "package.json"), manifest);
await writeFile(join(app, "pnpm-workspace.yaml"), stringify(workspace));
const project = "name: fixture-app\nversion: 1.0.0\n";
await writeFile(join(app, "jr.yaml"), project);
const run = await pnpm(app, env, root);
await run(["install", "--offline", "--lockfile-only", "--no-frozen-lockfile"]);
const lockFile = join(app, "pnpm-lock.yaml");
const lock = await readFile(lockFile, "utf8");

const files = Object.fromEntries(await Promise.all(["just-run.min.mjs", "install.mjs", "app-start.mjs"].map(async name => {
  const entry = "export {};\n" + (name === "install.mjs" ? installerMarker : "");
  await writeFile(join(jr, name), entry);
  return [name, { sha256: hash("sha256", entry) }];
})));
await writeFile(join(jr, "build.json"), JSON.stringify({ files, resources: {} }));

const invalid = at("invalid.install.mjs");
// 冻结安装采用锁定的传递边；即使 pnpm 成功，JR 也必须拒绝缺少必需包的结果。
const incomplete = parseDocument(lock);
const parentPin = incomplete.getIn(["importers", ".", "dependencies", "fixture-parent", "version"]);
assert.equal(typeof parentPin, "string");
assert.ok(incomplete.deleteIn(["snapshots", "fixture-parent@" + parentPin, "dependencies", needed]));
await writeFile(lockFile, incomplete.toString());
await assert.rejects(bundle(invalid, { directory: app, jr }), /直接依赖 @fixture\/needed 未安装/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });
await writeFile(lockFile, lock);

// 只在 pnpm 允许省略，JR 仍要求该绑定可用。
await writeFile(join(app, "jr.yaml"), project + "plugins: {missing: {package: " + direct + "}}\n");
await assert.rejects(bundle(invalid, { directory: app, jr }), /直接依赖 fixture-direct-drop 未安装/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });

// 同一个锁允许明确声明为可选的缺席引用；显式选择不得暗中改锁。
const plugins = {
  missing: { package: direct, optional: true },
  parent: { package: "fixture-parent", optional: true },
};
await writeFile(join(app, "jr.yaml"), project + stringify({ plugins }));
const optional = await bundle(archive, { directory: app, jr, bindings: { missing: "omit", parent: "include" } });
assert.deepEqual(optional.dependencies.missing, { package: direct, disposition: "omit" });
assert.equal(optional.dependencies.parent.disposition, "include");
const defaultChoice = await bundle(at("default.install.mjs"), { directory: app, jr });
assert.deepEqual(defaultChoice.dependencies, optional.dependencies);
await assert.rejects(bundle(invalid, { directory: app, jr, bindings: { missing: "include" } }), /missing.*include/);
await assert.rejects(bundle(invalid, { directory: app, jr, bindings: { parent: "omit" } }), /parent.*omit/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });
assert.equal(await readFile(lockFile, "utf8"), lock);
await writeFile(join(app, "jr.yaml"), project + "plugins: {bad: {package: fixture-broken}}\n");
await assert.rejects(bundle(invalid, { directory: app, jr }), /直接依赖 @fixture\/transitive-drop 未安装/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });

// 同一名字出现在忽略名单中，不代表仅开发依赖属于可省略的生产边。
const dev = at("dev-only");
await mkdir(dev);
await pack(join(dev, "dev.tgz"), "fixture-dev");
await writeFile(join(dev, "package.json"), JSON.stringify({ name: "dev-app", devDependencies: { "fixture-dev": "file:./dev.tgz" } }));
await writeFile(join(dev, "pnpm-workspace.yaml"), stringify({ ignoredOptionalDependencies: ["fixture-dev"] }));
await writeFile(join(dev, "jr.yaml"), project + "plugins: {dev: {package: fixture-dev, optional: true}}\n");
await (await pnpm(dev, env, root))(["install", "--offline", "--lockfile-only", "--no-frozen-lockfile"]);
const devLock = await readFile(join(dev, "pnpm-lock.yaml"), "utf8");
await assert.rejects(bundle(invalid, { directory: dev, jr, bindings: { dev: "omit" } }), /plugins\.dev.*optionalDependencies/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });
assert.equal(await readFile(join(dev, "pnpm-lock.yaml"), "utf8"), devLock);

// 开发绑定只改变 JR 交付选择，普通生产包和同包的普通绑定仍保留。
const choice = at("choice"), stageDefault = at("choice-default"), stageIncluded = at("choice-included"), stageShared = at("choice-shared");
await mkdir(choice);
await pack(join(choice, "dev.tgz"), "fixture-choice-dev", { action: true });
await pack(join(choice, "prod.tgz"), "fixture-choice-prod", { action: true });
const choicePackage = JSON.stringify({ name: "choice-app", version: "1.0.0",
  devDependencies: { "fixture-choice-dev": "file:./dev.tgz" },
  dependencies: { "fixture-choice-prod": "file:./prod.tgz" } });
const choiceManifest = stringify({ name: "choice-app", version: "1.0.0", plugins: {
  dev: { package: "fixture-choice-dev", dev: true },
  prodDev: { package: "fixture-choice-prod", dev: true },
} });
await writeFile(join(choice, "package.json"), choicePackage);
await writeFile(join(choice, "jr.yaml"), choiceManifest);
await (await pnpm(choice, env, root))(["install", "--offline", "--lockfile-only", "--no-frozen-lockfile"]);
const choiceLock = await readFile(join(choice, "pnpm-lock.yaml"), "utf8");
const choiceDefault = at("choice-default.mjs"), choiceIncluded = at("choice-included.mjs");
await bundle(choiceDefault, { directory: choice, jr });
await bundle(choiceIncluded, { directory: choice, jr, bindings: { dev: "include" } });
await Promise.all([stageDefault, stageIncluded, stageShared].map(dir => mkdir(dir)));
await extractArchive(choiceDefault, stageDefault);
await extractArchive(choiceIncluded, stageIncluded);
const defaultProject = join(stageDefault, "project"), includedProject = join(stageIncluded, "project");
assert.deepEqual(parse(await readFile(join(defaultProject, "jr.yaml"), "utf8")).plugins, {});
await assert.rejects(lstat(join(defaultProject, "node_modules/fixture-choice-dev")), { code: "ENOENT" });
await assert.rejects(lstat(join(defaultProject, "dev.tgz")), { code: "ENOENT" });
assert.equal(JSON.parse(await readFile(join(defaultProject, "node_modules/fixture-choice-prod/package.json"), "utf8")).name, "fixture-choice-prod");
const includedManifest = parse(await readFile(join(includedProject, "jr.yaml"), "utf8"));
assert.deepEqual(includedManifest.plugins.dev, { package: "fixture-choice-dev" });
assert.equal(JSON.parse(await readFile(join(includedProject, "node_modules/fixture-choice-dev/package.json"), "utf8")).name, "fixture-choice-dev");
assert.equal(JSON.parse(await readFile(join(includedProject, "package.json"), "utf8")).dependencies["fixture-choice-dev"], "file:./dev.tgz");
const originalImporter = parse(choiceLock).importers["."];
const includedImporter = parse(await readFile(join(includedProject, "pnpm-lock.yaml"), "utf8")).importers["."];
const defaultImporter = parse(await readFile(join(defaultProject, "pnpm-lock.yaml"), "utf8")).importers["."];
assert.deepEqual(includedImporter.dependencies["fixture-choice-dev"], originalImporter.devDependencies["fixture-choice-dev"]);
assert.equal(defaultImporter.devDependencies?.["fixture-choice-dev"], undefined);
assert.deepEqual(defaultImporter.dependencies["fixture-choice-prod"], originalImporter.dependencies["fixture-choice-prod"]);
assert.equal(await readFile(join(choice, "package.json"), "utf8"), choicePackage);
assert.equal(await readFile(join(choice, "pnpm-lock.yaml"), "utf8"), choiceLock);
await rename(join(choice, "dev.tgz"), join(choice, "retired.tgz"));
await bundle(at("choice-missing-omitted.mjs"), { directory: choice, jr });
await assert.rejects(bundle(at("choice-missing-included.mjs"), { directory: choice, jr, bindings: { dev: "include" } }));
await assert.rejects(lstat(at("choice-missing-included.mjs")), { code: "ENOENT" });
await rename(join(choice, "retired.tgz"), join(choice, "dev.tgz"));
await writeFile(join(choice, "jr.yaml"), stringify({ name: "choice-app", version: "1.0.0", plugins: {
  dev: { package: "fixture-choice-dev", dev: true }, shared: { package: "fixture-choice-dev" },
  prodDev: { package: "fixture-choice-prod", dev: true }, normal: { package: "fixture-choice-prod" },
} }));
await bundle(at("choice-shared.mjs"), { directory: choice, jr });
await extractArchive(at("choice-shared.mjs"), stageShared);
assert.equal(JSON.parse(await readFile(join(stageShared, "project/node_modules/fixture-choice-prod/package.json"), "utf8")).name, "fixture-choice-prod");
assert.deepEqual(parse(await readFile(join(stageShared, "project/jr.yaml"), "utf8")).plugins, {
  shared: { package: "fixture-choice-dev" }, normal: { package: "fixture-choice-prod" },
});
const sharedImporter = parse(await readFile(join(stageShared, "project/pnpm-lock.yaml"), "utf8")).importers["."];
assert.deepEqual(sharedImporter.dependencies["fixture-choice-dev"], originalImporter.devDependencies["fixture-choice-dev"]);
assert.equal(await readFile(join(choice, "package.json"), "utf8"), choicePackage);
assert.equal(await readFile(join(choice, "pnpm-lock.yaml"), "utf8"), choiceLock);
await rename(choice, at("choice-retired"));
for (const [cwd, name] of [[defaultProject, "fixture-choice-prod"], [includedProject, "fixture-choice-dev"],
  [join(stageShared, "project"), "fixture-choice-dev"]] as const) {
  const result = execFileSync(process.execPath, ["--input-type=module", "-e",
    "import value from './node_modules/" + name + "/index.mjs'; console.log(value());"], { cwd, env, encoding: "utf8" });
  assert.equal(result.trim(), name);
}

await rename(app, at("retired"));
await extractArchive(archive, receiver);
const restored = join(receiver, "project");
assert.deepEqual(parse(await readFile(join(restored, "jr.yaml"), "utf8")).plugins, plugins);
assert.equal(await readFile(join(restored, "package.json"), "utf8"), manifest);
assert.equal(await readFile(join(restored, "pnpm-lock.yaml"), "utf8"), lock);
assert.deepEqual(parse(await readFile(join(restored, "pnpm-workspace.yaml"), "utf8")), workspace);
assert.equal(JSON.parse(await readFile(join(restored, "node_modules", "fixture-extra", "package.json"), "utf8")).name, "fixture-extra");
await assert.rejects(lstat(join(restored, "node_modules", direct)), { code: "ENOENT" });
const parent = await realpath(join(restored, "node_modules", "fixture-parent"));
assert.equal(await realpath(join(receiver, optional.dependencies.parent.source)), join(parent, "jr.yaml"));
const modules = dirname(parent);
assert.equal(JSON.parse(await readFile(join(modules, needed, "package.json"), "utf8")).name, needed);
await assert.rejects(lstat(join(modules, transitive)), { code: "ENOENT" });
console.log("离线交付核对必需包、可选包与开发绑定；保留生产包和源锁，选入的开发包可在隔离目录运行。");
