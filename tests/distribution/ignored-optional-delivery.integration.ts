// node tests/distribution/ignored-optional-delivery.integration.ts
// 使用 PATH 中的 pnpm 11.9.0、临时存储与合成本地包，无需 JR 构建或包源。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { lstat, mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse, parseDocument, stringify } from "yaml";
import { extractArchive } from "../../plugins/delivery/archive.ts";
import { bundle } from "../../plugins/delivery/bundle.ts";
import { pnpm } from "../../src/pnpm.ts";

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

async function pack(path: string, name: string, deps: {
  dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>;
} = {}) {
  await writeFile(join(payload, "package.json"), JSON.stringify({ name, version: "1.0.0", ...deps }));
  const tar = process.platform === "win32" ? join(process.env.SystemRoot!, "System32", "tar.exe") : "/usr/bin/tar";
  execFileSync(tar, ["-czf", path, "-C", at("payload"), "package"], { cwd: root, env });
}
const needed = "@fixture/needed", transitive = "@fixture/transitive-drop", direct = "fixture-direct-drop";
await pack(at("needed.tgz"), needed);
const bundled = ".jr-bundled/" + hash("sha256", await readFile(at("needed.tgz"))) + ".tgz";
await mkdir(join(app, ".jr-bundled"));
await rename(at("needed.tgz"), join(app, bundled));
await pack(join(app, "parent.tgz"), "fixture-parent", {
  dependencies: { [needed]: "1.0.0" }, optionalDependencies: { [transitive]: "1.0.0" },
});
await pack(join(app, "extra.tgz"), "fixture-extra");
const manifest = JSON.stringify({
  name: "fixture-app", version: "1.0.0",
  dependencies: { "fixture-parent": "file:./parent.tgz", [direct]: "1.0.0" },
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

const entry = "export {};\n";
const files = Object.fromEntries(await Promise.all(["just-run.min.mjs", "install.mjs", "app-start.mjs"].map(async name => {
  await writeFile(join(jr, name), entry);
  return [name, { sha256: hash("sha256", entry) }];
})));
await writeFile(join(jr, "build.json"), JSON.stringify({ files, resources: {} }));
await bundle(archive, { project: app, jr });

const invalid = at("invalid.install.mjs");
// 冻结安装采用锁定的传递边；即使 pnpm 成功，JR 也必须拒绝缺少必需包的结果。
const incomplete = parseDocument(lock);
const parentPin = incomplete.getIn(["importers", ".", "dependencies", "fixture-parent", "version"]);
assert.equal(typeof parentPin, "string");
assert.ok(incomplete.deleteIn(["snapshots", "fixture-parent@" + parentPin, "dependencies", needed]));
await writeFile(lockFile, incomplete.toString());
await assert.rejects(bundle(invalid, { project: app, jr }), /直接依赖 @fixture\/needed 未安装/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });
await writeFile(lockFile, lock);

// 显式引用不是可省略的包边，不能产生缺件的应用。
await writeFile(join(app, "jr.yaml"), project + "plugins: {missing: {package: " + direct + "}}\n");
await assert.rejects(bundle(invalid, { project: app, jr }), /直接依赖 fixture-direct-drop 未安装/);
await assert.rejects(lstat(invalid), { code: "ENOENT" });

await rename(app, at("retired"));
await extractArchive(archive, receiver);
const restored = join(receiver, "project");
assert.equal(await readFile(join(restored, "package.json"), "utf8"), manifest);
assert.equal(await readFile(join(restored, "pnpm-lock.yaml"), "utf8"), lock);
assert.deepEqual(parse(await readFile(join(restored, "pnpm-workspace.yaml"), "utf8")), workspace);
assert.equal(JSON.parse(await readFile(join(restored, "node_modules", "fixture-extra", "package.json"), "utf8")).name, "fixture-extra");
await assert.rejects(lstat(join(restored, "node_modules", direct)), { code: "ENOENT" });
const parent = await realpath(join(restored, "node_modules", "fixture-parent"));
const modules = dirname(parent);
assert.equal(JSON.parse(await readFile(join(modules, needed, "package.json"), "utf8")).name, needed);
await assert.rejects(lstat(join(modules, transitive)), { code: "ENOENT" });
console.log("离线交付保留已锁定的必需包和未忽略的可选包，省略消费项目点名的可选包。");
