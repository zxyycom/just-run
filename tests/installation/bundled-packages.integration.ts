// node --test tests/installation/bundled-packages.integration.ts：真实 pnpm，独立离线项目及缓存。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { extractArchive, installerMarker } from "../../plugins/delivery/archive.ts";
import { bundle as packBundle } from "../../plugins/delivery/bundle.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { runPnpm, withPnpm } from "../../plugins/pnpm/pnpm.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr bundled-"));
const at = (name: string) => join(lab.path, name);
const read = (name: string) => readFile(at(name), "utf8");
async function put(name: string, data: unknown) {
  await mkdir(dirname(at(name)), { recursive: true });
  await writeFile(at(name), typeof data === "string" ? data : JSON.stringify(data));
}
const store = process.env.pnpm_config_store_dir ?? process.env.PNPM_CONFIG_STORE_DIR ?? at("store");
process.env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: at("home"), USERPROFILE: at("home"), JR_HOME: at("home/jr"), APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"),
  PNPM_HOME: at("pnpm"), pnpm_config_store_dir: store,
  pnpm_config_offline: "true", pnpm_config_trust_lockfile: "true", CI: "true",
  TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path,
};
const name = "@fake-jr/library";
const pluginSelector = "@fake-jr/plugin@1.0.0>" + name + "@1.0.0";
const bundle = at("distribution");
await put("distribution/packages/bundled.json", ["library"]);
await put("distribution/packages/library/package.json", { name, version: "1.0.0", type: "module", exports: "./index.mjs" });
await put("distribution/packages/library/index.mjs", 'export default "from-v1";\n');
await put("author/package.json", { name: "@fake-jr/plugin", version: "1.0.0", type: "module",
  dependencies: { [name]: "1.0.0" }, exports: "./index.mjs", bin: { "check-tool": "./cli.mjs" } });
await put("author/jr.yaml", "name: fake-plugin\nversion: 1.0.0\nexports:\n  actions:\n    value: ./index.mjs\n");
await put("author/index.mjs", `import value from "${name}"; export default () => value;\n`);
await put("author/cli.mjs", '#!/usr/bin/env node\nimport value from "./index.mjs"; console.log(value());\n');
await runPnpm(at("author"), ["pack", "--out", at("plugin.tgz")]);
async function project(dir: string) {
  await put(dir + "/package.json", { name: "consumer", version: "1.0.0", private: true });
  await put(dir + "/jr.yaml", "plugins: {}\n");
}
function value(dir: string) {
  return execFileSync(process.execPath, ["--input-type=module", "-e",
    'import run from "@fake-jr/plugin"; process.stdout.write(run())'], {
    cwd: at(dir), env: process.env, encoding: "utf8",
  });
}

await test("add 传递依赖、移走 JR 后运行并冻结恢复原锁", async () => {
  await project("app");
  const previous = process.cwd();
  process.chdir(lab.path);
  try {
    // 无路径前缀的 .tgz 仍是调用目录中的文件，不是同名普通包。
    await manageDependencies("add", { target: "plugin.tgz" }, { consumerManifest: at("app/jr.yaml"), resources: bundle });
  } finally {
    process.chdir(previous);
  }
  assert.equal(value("app"), "from-v1");
  const lock = await read("app/pnpm-lock.yaml");
  const config = parse(await read("app/pnpm-workspace.yaml"));
  assert.match(config.overrides[pluginSelector], /^file:\.\/\.jr-bundled\/[a-f0-9]{64}\.tgz$/);
  await rename(bundle, at("old-distribution"));
  await rm(at("app/node_modules"), { recursive: true });
  try {
    await manageDependencies("install", { frozenLockfile: true }, { consumerManifest: at("app/jr.yaml"), resources: bundle });
    assert.equal(value("app"), "from-v1");
    assert.equal(await read("app/pnpm-lock.yaml"), lock);
  } finally {
    await rename(at("old-distribution"), bundle);
  }
});

await test("归档内的直接 tgz、随版覆盖及命令链接可搬移", { skip: process.platform === "win32" }, async () => {
  const dir = "delivery";
  const plugin = "@fake-jr/plugin";
  await put(dir + "/package.json", { name: "consumer", version: "1.0.0", private: true, dependencies: { [name]: "1.0.0" } });
  await put(dir + "/jr.yaml", "plugins: {}\n");
  const tgz = at(dir + "/tool.tgz");
  await writeFile(tgz, await readFile(at("plugin.tgz")));
  await manageDependencies("add", { target: tgz }, { consumerManifest: at(dir + "/jr.yaml"), resources: bundle });
  await put(dir + "/jr.yaml", "name: sample\nversion: 1.2.3\n"
    + 'plugins: {tool: {package: "@fake-jr/plugin"}}\nexports: {actions: {hello: ./hello.mjs}}\n');
  await put(dir + "/hello.mjs", `export { default } from "${plugin}";\n`);
  const originalPackage = await read(dir + "/package.json");
  const originalLock = await read(dir + "/pnpm-lock.yaml");
  assert.equal(JSON.parse(originalPackage).dependencies[plugin], "file:" + tgz);
  assert.equal(JSON.parse(originalPackage).dependencies[name], "1.0.0");
  assert.equal(parse(originalLock).importers["."].dependencies[plugin].version, "file:tool.tgz");
  await rename(at(dir + "/node_modules"), at("author-modules"));

  const source = "export default 1;\n";
  const installer = source + installerMarker;
  const entry = { sha256: hash("sha256", source) };
  await put("delivery-jr/just-run.min.mjs", source);
  await put("delivery-jr/install.mjs", installer);
  await put("delivery-jr/app-start.mjs", source);
  await put("delivery-jr/build.json", {
    files: { "just-run.min.mjs": entry },
    resources: { "install.mjs": { sha256: hash("sha256", installer) }, "app-start.mjs": entry },
  });
  const options = { directory: at(dir), jr: at("delivery-jr") };
  const archive = at("app.install.mjs");
  await packBundle(archive, options);
  assert.equal(await read(dir + "/package.json"), originalPackage);
  assert.equal(await read(dir + "/pnpm-lock.yaml"), originalLock);
  // 上级已安装的同名包和已有缓存都不应补齐原件。
  await rename(at("author-modules"), at("node_modules"));
  await rm(tgz);
  await assert.rejects(packBundle(at("missing.install.mjs"), options), { code: "ENOENT", path: tgz });
  await rename(at("node_modules"), at("old-modules"));
  await rename(at(dir), at("old-project"));
  const restored = at("还原 应用");
  await mkdir(restored);
  assert.deepEqual(await extractArchive(archive, restored), { kind: "app", name: "sample", version: "1.2.3" });
  const cwd = join(restored, "project");
  const pkg = await readFile(join(cwd, "package.json"), "utf8");
  const lock = await readFile(join(cwd, "pnpm-lock.yaml"), "utf8");
  assert(!pkg.includes(at(dir)) && !lock.includes(at(dir)));
  assert.equal(JSON.parse(pkg).dependencies[plugin], "file:./tool.tgz");
  assert.equal(parse(lock).importers["."].dependencies[plugin].specifier, "file:./tool.tgz");
  assert.equal(execFileSync(process.execPath, ["--input-type=module", "-e",
    `import run from "./hello.mjs"; import local from "${name}"; process.stdout.write(JSON.stringify([run(), local]));`], {
    cwd, env: { HOME: process.env.HOME, JR_HOME: process.env.JR_HOME, PATH: "" }, encoding: "utf8",
  }), '["from-v1","from-v1"]');
  assert.equal(execFileSync(join(cwd, "node_modules/.bin/check-tool"), [], {
    cwd: lab.path, env: process.env, encoding: "utf8",
  }).trim(), "from-v1");
});

await test("install 从本地 tgz 的声明取得传递依赖；不改用户已有来源", async () => {
  await project("install");
  await put("install/package.json", { private: true, dependencies: { "@fake-jr/plugin": "file:../plugin.tgz" } });
  await manageDependencies("install", {}, { consumerManifest: at("install/jr.yaml"), resources: bundle });
  assert.equal(value("install"), "from-v1");
  await project("target-install");
  await put("target-install/package.json", { private: true, dependencies: { "@fake-jr/plugin": "file:../plugin.tgz" } });
  await put("target-install/jr.yaml", 'plugins:\n  plugin: {package: "@fake-jr/plugin"}\n');
  await manageDependencies("install", { target: "plugin" }, { consumerManifest: at("target-install/jr.yaml"), resources: bundle });
  assert.equal(value("target-install"), "from-v1");
  await put("other/package.json", { name, version: "1.0.0", type: "module", exports: "./index.mjs" });
  await put("other/index.mjs", 'export default "user-source";\n');
  await runPnpm(at("other"), ["pack", "--out", at("user.tgz")]);
  for (const [dir, selector] of [
    ["custom", name],
    ["custom-range", "@fake-jr/plugin@>=1.0.0>" + name + "@>=1.0.0"],
  ]) {
    await project(dir);
    if (selector === name) await put(dir + "/package.json", {
      name: dir, version: "1.0.0", private: true, dependencies: { [name]: "1.0.0" },
    });
    const custom = '# user config\noverrides:\n  "' + selector + '": "file:../user.tgz"\n';
    await put(dir + "/pnpm-workspace.yaml", custom);
    await manageDependencies("add", { target: at("plugin.tgz") }, { consumerManifest: at(dir + "/jr.yaml"), resources: bundle });
    assert.equal(value(dir), "user-source");
    if (selector === name) assert.match(await read(dir + "/node_modules/" + name + "/index.mjs"), /user-source/);
    assert.equal(await read(dir + "/pnpm-workspace.yaml"), custom);
    assert(!existsSync(at(dir + "/.jr-bundled")));
  }
});

await test("工作区内添加插件不重定向使用方原有兼容范围，也不为其他成员安装", async () => {
  await put("workspace/package.json", { private: true });
  const unrelated = name + ">unrelated";
  await put("workspace/pnpm-workspace.yaml", '# keep comment\npackages:\n  - apps/*\nlinkWorkspacePackages: true\n'
    + 'preferWorkspacePackages: true\noverrides:\n  "' + unrelated + '": 1.0.0\n');
  await put("workspace/apps/library/package.json", { name, version: "1.1.0", type: "module", exports: "./index.mjs" });
  await put("workspace/apps/library/index.mjs", 'export default "workspace-library";\n');
  const first = "workspace/apps/first";
  await project(first);
  await put(first + "/package.json", { name: "first", private: true, dependencies: { [name]: "^1.0.0" } });
  await project("workspace/apps/second");
  const valuePath = first + "/node_modules/" + name + "/index.mjs";
  await manageDependencies("install", {}, { consumerManifest: at(first + "/jr.yaml"), resources: bundle });
  const before = await read(valuePath);
  assert.match(before, /workspace-library/);
  await manageDependencies("add", { target: at("plugin.tgz") }, { consumerManifest: at(first + "/jr.yaml"), resources: bundle });
  const workspace = await read("workspace/pnpm-workspace.yaml");
  assert.match(workspace, /# keep comment/);
  const config = parse(workspace);
  assert.equal(config.overrides[unrelated], "1.0.0");
  assert.match(config.overrides[pluginSelector], /^file:\.\/\.jr-bundled\//);
  assert.equal(value(first), "from-v1");
  assert.equal(await read(valuePath), before);
  assert(!existsSync(at("workspace/apps/second/node_modules")));
});

await test("首次安装和普通恢复都优先采用 pnpm 配置的同版本工作区来源", async () => {
  const dir = "locked-workspace";
  await project(dir);
  await put(dir + "/package.json", { name: "locked-consumer", private: true, dependencies: { [name]: "1.0.0" } });
  await put(dir + "/pnpm-workspace.yaml", "packages: [local]\n");
  await put(dir + "/local/package.json", { name, version: "1.0.0" });
  await put(dir + "/local/index.js", 'module.exports = "local-source";\n');
  process.env.pnpm_config_link_workspace_packages = "true";
  try {
    await manageDependencies("install", {}, { consumerManifest: at(dir + "/jr.yaml"), resources: bundle });
    const lock = await read(dir + "/pnpm-lock.yaml");
    assert.match(lock, /version: link:local/);
    await manageDependencies("install", {}, { consumerManifest: at(dir + "/jr.yaml"), resources: bundle });
    assert.equal(await read(dir + "/pnpm-lock.yaml"), lock);
    assert.match(await read(dir + "/node_modules/" + name + "/index.js"), /local-source/);
    assert(!existsSync(at(dir + "/.jr-bundled")));
  } finally {
    delete process.env.pnpm_config_link_workspace_packages;
  }
});

await test("后续接入失败回滚配置、锁、包声明和新增压缩包", async () => {
  await project("failure");
  const before = await read("failure/package.json");
  await assert.rejects(withPnpm({ directory: at("failure"), operation: "add", target: at("plugin.tgz") },
    async () => { assert.equal(value("failure"), "from-v1"); throw new Error("apply failed"); }, bundle), /apply failed/);
  assert.equal(await read("failure/package.json"), before);
  for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".jr-bundled", "node_modules"]) {
    assert(!existsSync(at("failure/" + file)), file);
  }
});

await test("仅当前安装解析的依赖才生成映射或制品", async () => {
  await project("unrelated");
  await withPnpm({ directory: at("unrelated"), operation: "install" }, async () => {}, bundle);
  await put("dev-only/package.json", { name: "dev-only", version: "1.0.0", devDependencies: { [name]: "1.0.0" } });
  await runPnpm(at("dev-only"), ["pack", "--out", at("dev-only.tgz")]);
  await manageDependencies("add", { target: at("dev-only.tgz") }, { consumerManifest: at("unrelated/jr.yaml"), resources: bundle });
  await manageDependencies("add", { target: at("author") }, { consumerManifest: at("unrelated/jr.yaml"), resources: bundle });
  assert.match(JSON.parse(await read("unrelated/package.json")).dependencies["@fake-jr/plugin"], /^link:/);
  assert(!existsSync(at("unrelated/pnpm-workspace.yaml")));
  assert(!existsSync(at("unrelated/.jr-bundled")));
});

await test("新版 JR 不替换旧锁，并可为另一个精确版本增加独立来源", async () => {
  await put("new-distribution/packages/bundled.json", ["library"]);
  await put("new-distribution/packages/library/package.json", { name, version: "2.0.0", type: "module", exports: "./index.mjs" });
  await put("new-distribution/packages/library/index.mjs", 'export default "from-v2";\n');
  const oldLock = await read("app/pnpm-lock.yaml");
  const oldConfig = await read("app/pnpm-workspace.yaml");
  await manageDependencies("install", {}, { consumerManifest: at("app/jr.yaml"), resources: at("new-distribution") });
  assert.equal(value("app"), "from-v1");
  assert.equal(await read("app/pnpm-lock.yaml"), oldLock);
  assert.equal(await read("app/pnpm-workspace.yaml"), oldConfig);

  await put("author2/package.json", { name: "@fake-jr/second", version: "1.0.0", type: "module",
    dependencies: { [name]: "2.0.0" }, exports: "./index.mjs" });
  await put("author2/index.mjs", `export {default} from "${name}";\n`);
  await runPnpm(at("author2"), ["pack", "--out", at("second.tgz")]);
  await manageDependencies("add", { target: at("second.tgz") }, { consumerManifest: at("app/jr.yaml"), resources: at("new-distribution") });
  const config = parse(await read("app/pnpm-workspace.yaml"));
  assert.equal(config.overrides[pluginSelector], parse(oldConfig).overrides[pluginSelector]);
  assert.match(config.overrides["@fake-jr/second@1.0.0>" + name + "@2.0.0"], /^file:\.\/\.jr-bundled\//);
  assert.equal(value("app"), "from-v1");
  const result = execFileSync(process.execPath, ["--input-type=module", "-e",
    'import value from "@fake-jr/second"; process.stdout.write(value)'], {
    cwd: at("app"), env: process.env, encoding: "utf8",
  });
  assert.equal(result, "from-v2");
});

await test("pnpm 解析失败也撤回新增覆盖和压缩包", async () => {
  await project("resolution-failure");
  await put("bad-author/package.json", { name: "bad-plugin", version: "1.0.0",
    dependencies: { [name]: "1.0.0", "unavailable-fake-jr-package": "1.0.0" } });
  await runPnpm(at("bad-author"), ["pack", "--out", at("bad-plugin.tgz")]);
  const config = "# user settings\noverrides:\n  unrelated: 1.0.0\n";
  await put("resolution-failure/pnpm-workspace.yaml", config);
  const before = await read("resolution-failure/package.json");
  await assert.rejects(manageDependencies("add", { target: at("bad-plugin.tgz") }, { consumerManifest: at("resolution-failure/jr.yaml"), resources: bundle }), /pnpm.*失败/);
  assert.equal(await read("resolution-failure/package.json"), before);
  assert.equal(await read("resolution-failure/pnpm-workspace.yaml"), config);
  for (const file of ["pnpm-lock.yaml", ".jr-bundled", "node_modules"]) {
    assert(!existsSync(at("resolution-failure/" + file)), file);
  }
});

await test("完整构建入口定位随版清单并通过 file: 接入本地压缩包", async () => {
  const repository = join(import.meta.dirname, "../..");
  const dist = at("built");
  execFileSync("bun", ["run", "build", dist], {
    cwd: repository, env: process.env, encoding: "utf8", timeout: 180_000, stdio: "pipe",
  });
  await put("built/packages/bundled.json", ["fake"]);
  await put("built/packages/fake/package.json", { name, version: "1.0.0", type: "module", exports: "./index.mjs" });
  await put("built/packages/fake/index.mjs", 'export default "built-resource";\n');
  const directory = "cli-file";
  await project(directory);
  const path = at(directory + "/plugin.tgz");
  if (process.platform === "win32") await writeFile(path, await readFile(at("plugin.tgz")));
  else await symlink(at("plugin.tgz"), path);
  const result = execFileSync(process.execPath, [join(dist, "just-run.min.mjs"), "add", "file:plugin.tgz", "--in", "."], {
    cwd: at(directory), env: { ...process.env, JR_INVOKED_AS: "global-jr" }, encoding: "utf8", timeout: 45_000,
  });
  assert.partialDeepStrictEqual(JSON.parse(result), {
    packages: [{ name: "@fake-jr/plugin", version: "1.0.0", alias: "plugin" }],
    tools: [{ alias: "plugin", version: "1.0.0" }],
  });
  assert.equal(value(directory), "built-resource");
});
