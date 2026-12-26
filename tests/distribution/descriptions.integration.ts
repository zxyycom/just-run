// node tests/distribution/descriptions.integration.ts：只使用临时 JR_HOME、本地发行目录和离线 pnpm。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build as buildShared } from "../../plugins/build/index.ts";
import { describe } from "../../plugins/declarations/project.ts";
import { object } from "../../plugins/contracts/model.ts";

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
  const result: unknown = JSON.parse(jr("outside", "plugin", "info", name, ...args));
  assert(object(result), name);
  return result;
}
const put = (file: string, data: unknown) => writeFile(at(file), typeof data === "string" ? data : JSON.stringify(data));
for (const dir of ["author", "consumer", "outside", "pack", "legacy"]) await mkdir(at(dir));
await put("author/package.json", { name: "guide", version: "1.0.0", files: ["jr.yaml", "print.mjs"] });
await put("author/print.mjs", [
  'import {readFileSync, writeFileSync} from "node:fs";',
  'writeFileSync(process.env.JR_HOME + "/executed", "yes");',
  'export default ({text, path}) => text ?? JSON.parse(readFileSync(path, "utf8")).text;',
].join("\n"));
const sample = { path: "sample.json" };
async function build(version: string) {
  await put("author/sample.json", { text: version });
  await put("author/README.md", "# Guide " + version + "\n");
  await put("author/resources.yaml", { "docs/start.md": "./README.md", "sample.json": "./sample.json" });
  await put("author/jr.yaml", {
    name: "guide", version, description: "文档", resources: "./resources.yaml",
    plugins: { hidden: { module: "./private.mjs", dev: true } },
    exports: {
      cli: { guide: { commands: {
        show: { alias: "s", description: "显示", commands: {
          "file <path>": { call: "$print", examples: [sample], help: "用 {cli} 显示 " + version },
        } },
        "text write <text>": { call: "$print", options: { upper: { type: "boolean", description: "大写" } } },
      } } },
      actions: { print: { module: "./print.mjs", examples: [{ text: version }] } },
    },
  });
  jr("author", "build");
  jr("author", "publish", "dist", "../feed");
}

const author = ["--project", at("author")];
const pkg = ["--project", at("pack")];
const app = ["--project", at("consumer")];
const deep = ["--path", "s file"];
async function verifyLeaf(name: string, version: string, options: string[]) {
  const leaf = info(name, ...options, ...deep);
  assert.partialDeepStrictEqual(leaf, {
    version, mode: "parameters", examples: [sample], positional: [{ field: "path", required: true }],
    declaration: { project: "guide", version, name: "guide", path: ["show", "file"] },
    binding: { kind: "action", action: "print", project: "guide", version },
  });
  assert(!("inputFields" in leaf || "inputBase" in leaf));
  assert(typeof leaf.invocation === "string" && typeof leaf.resourceRoot === "string");
  assert(object(leaf.location) && typeof leaf.location.entry === "string");
  assert.equal(leaf.help, "用 " + leaf.invocation + " 显示 " + version);
  assert.doesNotMatch(JSON.stringify(leaf), /private\.mjs|print\.mjs|hidden/);
  if (leaf.resources === undefined) assert.equal(options[1], at("author"));
  else assert.deepEqual([...leaf.resources as string[]].sort(), ["docs/start.md", "sample.json"]);
  assert.deepEqual(leaf.example, sample);
  assert.deepEqual(JSON.parse(await readFile(join(leaf.resourceRoot, sample.path), "utf8")), { text: version });
  return {
    entry: leaf.location.entry, environment: leaf.location.environment,
    invocation: leaf.invocation, resourceRoot: leaf.resourceRoot,
  };
}

await build("1.0.0");
await verifyLeaf("guide", "1.0.0", author);
jr("author", "pack", "../guide.tgz");
await put("pack/package.json", { name: "reader", private: true });
await put("pack/jr.yaml", { plugins: { lib: { package: "guide" } } });
jr("pack", "add", "../guide.tgz", "--project", ".");
await put("consumer/jr.yaml", { plugins: { lib: "../feed/jr.yaml" } });
jr("consumer", "install", "--project", ".");
jr("outside", "use", "../feed/jr.yaml");
await rename(at("author/dist"), at("moved tool"));
await rename(at("moved tool/guide.mjs"), at("moved tool/renamed.mjs"));
await put("moved tool/build.json", { version: "stale" });
await rename(at("author"), at("retired"));
await verifyLeaf("guide", "1.0.0", [...pkg, "--alias", "lib"]);
const file = at("moved tool/renamed.mjs");
const direct = ["--artifact", file];
// 根层只展示可选分支；沿别名查询后才出现叶子的参数、示例和绑定。
const top = info("guide", ...direct);
assert(Array.isArray(top.commands) && top.commands.length === 2);
assert.partialDeepStrictEqual(top.commands, [
  { name: "show", aliases: ["s"], description: "显示" }, { name: "text" },
]);
assert(!("examples" in top || "help" in top || "binding" in top));
const standalone = await verifyLeaf("guide", "1.0.0", direct);
const first = await verifyLeaf("guide", "1.0.0", []);
assert.equal(standalone.entry, file);
const deliveredDoc = top.documentation;
assert.deepEqual(deliveredDoc, { status: "available", entry: at("moved tool/docs/start.md") });
assert.equal(await readFile(at("moved tool/docs/start.md"), "utf8"), "# Guide 1.0.0\n");
const installed: unknown = JSON.parse(jr("outside", "project", "info", "lib", ...app));
assert(object(installed) && typeof installed.directory === "string");
const installedEntry = join(installed.directory, "docs/start.md");
assert.deepEqual(installed.documentation, { status: "available", entry: installedEntry });
assert.equal(await readFile(installedEntry, "utf8"), "# Guide 1.0.0\n");
const installedDirect = await describe({ file: join(installed.directory, "jr.yaml") });
assert.deepEqual(installedDirect.documentation, installed.documentation);
const packed: unknown = JSON.parse(jr("outside", "project", "info", "lib", ...pkg));
assert(object(packed) && typeof packed.directory === "string");
assert.deepEqual(packed.documentation, { status: "available", entry: join(packed.directory, "docs/start.md") });
assert.equal(await readFile(join(packed.directory, "docs/start.md"), "utf8"), "# Guide 1.0.0\n");
assert.match(standalone.invocation, /renamed\.mjs.* s file$/);
assert.notEqual(first.entry, file);
assert.equal(first.environment, "embedded");
assert.partialDeepStrictEqual(info("guide", ...app, "--alias", "lib", "--path", "text write"), { options: { upper: { description: "大写" } } });
assert.deepEqual(info("print", "--alias", "guide", "--kind", "action").examples, [{ text: "1.0.0" }]);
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
jr("consumer", "update", "--project", ".");
const locked = await readFile(at("consumer/jr.lock"), "utf8");
const next = await verifyLeaf("guide", "2.0.0", [...app, "--alias", "lib"]);
assert.notEqual(next.entry, first.entry);
assert.throws(() => info("lib.guide", ...app, "--version", "lib@1.0.0", ...deep), { status: 1, stderr: /找不到公开入口.*lib\.guide/ });
assert.partialDeepStrictEqual(info("guide", ...app, "--alias", "lib", "--version", "1.0.0", ...deep), {
  version: "1.0.0", location: { entry: first.entry },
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
assert.throws(() => info("guide", "--project", at("legacy"), ...deep), { status: 1, stderr: /old@0\.1\.0.*未提供结构化.*--help/ });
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
