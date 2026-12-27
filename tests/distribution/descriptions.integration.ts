// node tests/distribution/descriptions.integration.ts：只使用临时 JR_HOME、本地发行目录和离线 pnpm。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build as buildShared } from "../../plugins/build/index.ts";
import { describe } from "../../plugins/declarations/inspect.ts";
import { isStringArray, object } from "../../plugins/contracts/model.ts";
import { readDocument } from "../../plugins/dsl/document.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr descriptions-"));
const root = await realpath(lab.path);
const at = (file: string) => join(root, file);
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: at("home"), HOME: root, USERPROFILE: root,
  TMPDIR: root, TEMP: root, TMP: root, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
};
process.env.JR_HOME = env.JR_HOME;
function run(dir: string, file: string, args: string[], as = "") {
  return execFileSync(process.execPath, [file, ...args], {
    cwd: at(dir), env: { ...env, JR_INVOKED_AS: as }, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  }).trim();
}
const jr = (dir: string, ...args: string[]) => run(dir, cli, args, "global-jr");
function info(name: string, ...args: string[]) {
  const result: unknown = JSON.parse(jr("outside", "show", name, ...args));
  assert(object(result), name);
  return result;
}
const put = (file: string, data: unknown) => writeFile(at(file), typeof data === "string" ? data : JSON.stringify(data));
for (const dir of ["author", "consumer", "outside", "pack", "legacy"]) await mkdir(at(dir));
await put("author/package.json", { name: "guide", version: "1.0.0", files: ["jr.yaml", "print.mjs", "lib/jr.yaml", "lib/run.mjs"] });
await put("author/print.mjs", [
  'import {readFileSync, writeFileSync} from "node:fs";',
  'writeFileSync(process.env.JR_HOME + "/executed", "yes");',
  'export default ({text, path}) => text ?? JSON.parse(readFileSync(path, "utf8")).text;',
].join("\n"));
const sample = { path: "sample.json" };
const page = (entry: string, section: string) => ({ status: "available", entry, link: entry + "#" + section });
async function build(version: string) {
  await put("author/sample.json", { text: version });
  await put("author/README.md", "# Guide " + version + "\n");
  await put("author/steps.md", "# 文件 " + version + "\n");
  await put("author/resources.yaml", { "docs/start.md": "./README.md", "guide.md": "./steps.md", "sample.json": "./sample.json" });
  const manifest = {
    name: "guide", version, description: "文档", docs: "./README.md#首页", resources: "./resources.yaml",
    plugins: { hidden: { module: "./private.mjs", dev: true } },
    exports: {
      cli: { guide: { commands: {
        show: { alias: "s", description: "显示", docs: "./steps.md#显示", commands: {
          "file <path>": { call: "$print", docs: "./steps.md#文件", examples: [sample], help: "用 {cli} 显示 " + version },
        } },
        "text write <text>": { call: "$print", options: { upper: { type: "boolean", description: "大写" } } },
      } } },
      actions: { print: { module: "./print.mjs", docs: "./steps.md#打印", examples: [{ text: version }] } },
    },
  };
  await put("author/jr.yaml", manifest);
  jr("author", "build");
  jr("author", "publish", "dist", "../feed");
  return manifest;
}

const author = ["--in", at("author")];
const pkg = ["--in", at("pack")];
const app = ["--in", at("consumer")];
const deep = ["--path", "s file"];
async function verifyLeaf(name: string, version: string, options: string[]) {
  const leaf = info(name, ...options, ...deep);
  assert.partialDeepStrictEqual(leaf, {
    version, mode: "parameters", examples: [sample], positional: [{ field: "path", required: true }],
    declaration: { provider: "guide", version, name: "guide", path: ["show", "file"] },
    binding: { kind: "action", action: "print", provider: "guide", version },
  });
  assert(!("inputFields" in leaf || "inputBase" in leaf));
  assert(typeof leaf.invocation === "string" && typeof leaf.resourceRoot === "string");
  assert(object(leaf.location) && typeof leaf.location.entry === "string");
  assert.equal(leaf.help, "用 " + leaf.invocation + " 显示 " + version);
  assert.doesNotMatch(JSON.stringify(leaf), /private\.mjs|print\.mjs|hidden/);
  if (leaf.resources === undefined) assert.equal(options[1], at("author"));
  else {
    assert(isStringArray(leaf.resources));
    assert.deepEqual(leaf.resources.toSorted(), ["docs/start.md", "guide.md", "sample.json"]);
  }
  const guide = join(leaf.resourceRoot, options[1] === at("author") ? "steps.md" : "guide.md");
  assert.deepEqual(leaf.docs, page(guide, "文件"));
  assert.equal(await readFile(guide, "utf8"), "# 文件 " + version + "\n");
  assert.deepEqual(leaf.example, sample);
  assert.deepEqual(JSON.parse(await readFile(join(leaf.resourceRoot, sample.path), "utf8")), { text: version });
  return {
    entry: leaf.location.entry, environment: leaf.location.environment,
    invocation: leaf.invocation, resourceRoot: leaf.resourceRoot,
  };
}

const original = await build("1.0.0");
await verifyLeaf("guide", "1.0.0", author);
// 包内依赖的 defs 按挂载位置解释；同名的普通数据无需符合文档语法。
await mkdir(at("author/lib"));
const snippet = { call: "./run.mjs", docs: "./source.md#示例" };
const defs = { snippet, lost: { ...snippet, docs: "./missing.md" }, data: { docs: { other: true } } };
await put("author/lib/run.mjs", "export default () => 1;");
await put("author/lib/source.md", "# 示例");
await put("author/lib/resources.yaml", { "renamed.md": "./source.md", "missing.md": { content: "同名假页" } });
await put("author/lib/jr.yaml", { resources: "./resources.yaml", exports: { cli: { explicit: snippet } }, defs });
const extra = { commands: { snippet: "lib#/defs/snippet", lost: "lib#/defs/lost", explicit: "lib#cli/explicit" } };
await put("author/jr.yaml", { ...original, plugins: { ...original.plugins, lib: "./lib/jr.yaml" },
  exports: { ...original.exports, cli: { ...original.exports.cli, extra } } });
jr("author", "pack", "../guide.tgz");
await put("pack/package.json", { name: "reader", private: true });
await put("pack/jr.yaml", { plugins: { lib: { package: "guide" } } });
jr("pack", "add", "../guide.tgz", "--in", ".");
await put("consumer/jr.yaml", { plugins: { lib: "../feed/jr.yaml" } });
jr("consumer", "install", "--in", ".");
jr("outside", "use", "../feed/jr.yaml");
await rename(at("author/dist"), at("moved tool"));
await rename(at("moved tool/guide.mjs"), at("moved tool/renamed.mjs"));
await put("moved tool/build.json", { version: "stale" });
await rename(at("author"), at("retired"));
await verifyLeaf("guide", "1.0.0", [...pkg, "--from", "lib"]);
const file = at("moved tool/renamed.mjs");
const direct = ["--artifact", file];
// 根层只展示可选分支；沿别名查询后才出现叶子的参数、示例和绑定。
const top = info("guide", ...direct);
assert(Array.isArray(top.commands) && top.commands.length === 2);
assert.partialDeepStrictEqual(top.commands, [
  { name: "show", aliases: ["s"], description: "显示" }, { name: "text" },
]);
assert(!("examples" in top || "help" in top || "binding" in top || "docs" in top));
assert.deepEqual(info("guide", ...direct, "--path", "show").docs, page(at("moved tool/guide.md"), "显示"));
const standalone = await verifyLeaf("guide", "1.0.0", direct);
const first = await verifyLeaf("guide", "1.0.0", []);
assert.equal(standalone.entry, file);
const deliveredDoc = top.documentation;
assert.deepEqual(deliveredDoc, page(at("moved tool/docs/start.md"), "首页"));
assert.equal(await readFile(at("moved tool/docs/start.md"), "utf8"), "# Guide 1.0.0\n");
const installed: unknown = JSON.parse(jr("outside", "deps", "lib", ...app));
assert(object(installed) && typeof installed.directory === "string");
const installedEntry = join(installed.directory, "docs/start.md");
assert.deepEqual(installed.documentation, page(installedEntry, "首页"));
assert.equal(await readFile(installedEntry, "utf8"), "# Guide 1.0.0\n");
const installedDirect = await describe({ file: join(installed.directory, "jr.yaml") });
assert.deepEqual(installedDirect.documentation, installed.documentation);
const packed: unknown = JSON.parse(jr("outside", "deps", "lib", ...pkg));
assert(object(packed) && typeof packed.directory === "string");
assert.deepEqual(packed.documentation, page(join(packed.directory, "docs/start.md"), "首页"));
assert.deepEqual(info("print", ...pkg, "--from", "lib", "--kind", "action").docs, page(join(packed.directory, "guide.md"), "打印"));
assert.equal(await readFile(join(packed.directory, "docs/start.md"), "utf8"), "# Guide 1.0.0\n");
const subpage = join(packed.directory, "lib/renamed.md");
assert.equal(await readFile(subpage, "utf8"), "# 示例");
const subproject = await readDocument(join(packed.directory, "lib/jr.yaml"));
assert(object(subproject) && object(subproject.documentation));
assert.deepEqual(subproject.defs, defs);
assert.deepEqual(subproject.documentation.sources, { "source.md": "renamed.md" });
await buildShared({ file: join(packed.directory, "jr.yaml"), args: [at("rebuilt")] }, { entries: { cli: ["extra"] } });
assert.deepEqual(info("extra", "--artifact", at("rebuilt/extra.mjs"), "--path", "snippet").docs, page(at("rebuilt/renamed.md"), "示例"));
for (const path of ["explicit", "snippet"]) {
  assert.deepEqual(info("extra", ...pkg, "--from", "lib", "--path", path).docs, page(subpage, "示例"));
}
assert.deepEqual(info("extra", ...pkg, "--from", "lib", "--path", "lost").docs, { status: "unavailable" });
// 挂载已改名的插件包后重新构建：不能拿消费方的同名文件，也不能退回插件首页。
await put("pack/steps.md", "wrong owner");
await put("pack/jr.yaml", { plugins: { lib: { package: "guide" } }, resources: ["steps.md"], exports: { cli: { view: "lib#cli/guide" } } });
await buildShared({ file: at("pack/jr.yaml"), args: [] });
const mounted = info("view", "--artifact", at("pack/dist/view.mjs"), ...deep);
assert.deepEqual(mounted.docs, page(at("pack/dist/guide.md"), "文件"));
assert.equal(await readFile(at("pack/dist/guide.md"), "utf8"), "# 文件 1.0.0\n");
assert.match(standalone.invocation, /renamed\.mjs.* s file$/);
assert.notEqual(first.entry, file);
assert.equal(first.environment, "embedded");
assert.partialDeepStrictEqual(info("guide", ...app, "--from", "lib", "--path", "text write"), { options: { upper: { description: "大写" } } });
const print = info("print", "--from", "guide", "--kind", "action");
assert.deepEqual(print.examples, [{ text: "1.0.0" }]);
assert.deepEqual(print.docs, page(join(first.resourceRoot, "guide.md"), "打印"));
// 另建目录项模拟同名坏页，不能写坏制品仓库的硬链接。
const guide = join(installed.directory, "guide.md");
const before = await readFile(at("consumer/jr.lock"), "utf8");
await unlink(guide);
await writeFile(guide, "wrong version", { flag: "wx" });
assert.throws(() => info("print", ...app, "--from", "lib", "--kind", "action"), { status: 1, stderr: /guide\.md.*摘要/ });
jr("consumer", "install", "--in", ".", "--frozen-lockfile");
assert.equal(await readFile(at("consumer/jr.lock"), "utf8"), before);
assert.equal(await readFile(guide, "utf8"), "# 文件 1.0.0\n");
assert.throws(() => info("guide", "--path", "s gone"), { status: 1, stderr: /找不到子命令.*gone/ });
assert.throws(() => info("absent", "--kind", "action"), { status: 1, stderr: /未安装.*动作/ });
assert(!existsSync(at("home/executed")));
assert.match(run("outside", file, ["s", "file", "--help"]), /显示 1\.0\.0/);
assert.match(jr("outside", "guide", "s", "file", "--help"), /显示 1\.0\.0/);
assert(!existsSync(at("home/executed")));
assert.equal(jr("outside", "guide", "s", "file", join(first.resourceRoot, sample.path)), "1.0.0");
assert(existsSync(at("home/executed")));

await rename(at("retired"), at("author"));
await build("2.0.0");
jr("consumer", "update", "--in", ".");
const locked = await readFile(at("consumer/jr.lock"), "utf8");
const next = await verifyLeaf("guide", "2.0.0", [...app, "--from", "lib"]);
assert.notEqual(next.entry, first.entry);
assert.throws(() => info("lib.guide", ...app, "--version", "lib@1.0.0", ...deep), { status: 1, stderr: /找不到公开入口.*lib\.guide/ });
assert.partialDeepStrictEqual(info("guide", ...app, "--from", "lib", "--version", "1.0.0", ...deep), {
  version: "1.0.0", location: { entry: first.entry }, docs: page(join(first.resourceRoot, "guide.md"), "文件"),
});
assert.equal(await readFile(at("consumer/jr.lock"), "utf8"), locked);
assert.equal(info("guide", ...deep).version, "1.0.0");
// 使用方未公开依赖动作；命令自身的绑定仍须按调用时选版，不借用默认锁或全局同名工具。
await put("consumer/jr.yaml", { plugins: { lib: "../feed/jr.yaml" }, exports: { cli: { "read <text>": "$lib.print" } } });
assert.partialDeepStrictEqual(info("read", ...app), { binding: { version: "2.0.0" } });
assert.partialDeepStrictEqual(info("read", ...app, "--version", "lib@1.0.0"), { binding: { version: "1.0.0" } });
assert.throws(() => info("lib.print", ...app, "--kind", "action"), { status: 1, stderr: /未公开动作/ });
await put("consumer/jr.yaml", { plugins: { lib: "../feed/jr.yaml" }, exports: { cli: { other: "lib#cli/guide" } } });
assert.throws(() => info("other", ...app), { status: 1, stderr: /不是结构化命令树/ });
await put("legacy/jr.yaml", { name: "old", version: "0.1.0", exports: { cli: { guide: "./guide.mjs" } } });
await put("legacy/guide.mjs", 'console.log("legacy");');
assert.equal(run("legacy", cli, ["guide"], "jr"), "legacy");
assert.throws(() => info("guide", "--in", at("legacy"), ...deep), { status: 1, stderr: /old@0\.1\.0.*未提供结构化.*--help/ });
// 使用同一文件时要按导出名恢复来源。启动键不能由文件名推断。
await put("legacy/jr.yaml", {
  name: "dual", defaultCli: "first", exports: { cli: { first: { call: "./fn.mjs" }, second: { call: "./fn.mjs" } } },
});
await put("legacy/fn.mjs", "export default (_, ctx) => ctx.action;");
await buildShared({ file: at("legacy/jr.yaml"), args: [] }, { cli: { first: "both.mjs", second: "both.mjs" } });
const both = at("legacy/dist/both.mjs");
const shared = info("second", "--artifact", both);
assert.partialDeepStrictEqual(shared, { location: { entry: both, invokedAs: "second" }, declaration: { name: "second" } });
assert.equal(run("outside", both, [], "second"), "second");
console.log("源码、插件包、移动后的独立制品、安装、选版、不可挂载、旧制品诊断与共用入口通过");
