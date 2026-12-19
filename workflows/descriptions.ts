// node workflows/descriptions.ts：只使用临时 JR_HOME、本地发行目录和离线 pnpm。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build as buildShared } from "../plugins/build/index.ts";
import { readDescription } from "../src/descriptions.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr descriptions-"));
const root = await realpath(lab.path);
const at = (file: string) => join(root, file);
const cli = join(import.meta.dirname, "../src/cli.ts");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: at("home"), HOME: root, USERPROFILE: root,
  TMPDIR: root, TEMP: root, TMP: root, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
};
function run(dir: string, file: string, args: string[], as = "") {
  return execFileSync(process.execPath, [file, ...args], {
    cwd: at(dir), env: { ...env, JR_INVOKED_AS: as }, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  }).trim();
}
const jr = (dir: string, ...args: string[]) => run(dir, cli, args, "global-jr");
const info = (name: string, ...args: string[]) => JSON.parse(jr("outside", "plugin", "info", name, ...args));
const put = (file: string, data: unknown) => writeFile(at(file), typeof data === "string" ? data : JSON.stringify(data));
for (const dir of ["author", "consumer", "outside", "pack", "legacy"]) await mkdir(at(dir));
await put("author/package.json", { name: "guide", version: "1.0.0", files: ["jr.yaml", "print.mjs"] });
await put("author/print.mjs", [
  'import {writeFileSync} from "node:fs";',
  'writeFileSync(process.env.JR_HOME + "/executed", "yes");',
  'export default ({text}) => text;',
].join("\n"));
const sample = { path: "sample.json" };
async function build(version: string) {
  await put("author/sample.json", { text: version });
  await put("author/jr.yaml", {
    name: "guide", version, description: "文档", resources: ["sample.json"],
    devPlugins: { hidden: "./private.mjs" },
    exports: {
      cli: { guide: { commands: {
        show: { alias: "s", description: "显示", commands: {
          "file <path>": { call: "$print", input: "file", inputFields: { text: "text" }, examples: [sample], help: "用 {cli} 读取 " + version },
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
async function verify(name: string, version: string, options: string[]) {
  const top = info(name, ...options);
  assert.deepEqual(top.commands, [
    { name: "show", aliases: ["s"], description: "显示" }, { name: "text", aliases: [], description: "" },
  ]);
  assert(!top.examples && !top.help && !top.binding);
  const leaf = info(name, ...options, ...deep);
  assert.partialDeepStrictEqual(leaf, {
    version, mode: "file", examples: [sample], positional: [{ field: "path", required: true }],
    inputFields: { text: "text" }, inputBase: { document: "fileDirectory", argv: "cwd", stdin: "cwd" },
    declaration: { project: "guide", version, name: "guide", path: ["show", "file"] },
    binding: { kind: "action", action: "print", project: "guide", version },
  });
  assert.equal(leaf.help, "用 " + leaf.invocation + " 读取 " + version);
  assert.doesNotMatch(JSON.stringify(leaf), /private\.mjs|print\.mjs|hidden/);
  assert.deepEqual(leaf.resources, ["sample.json"]);
  assert.deepEqual(JSON.parse(await readFile(join(leaf.resourceRoot, leaf.example.path), "utf8")), { text: version });
  return leaf;
}

await build("1.0.0");
await verify("guide", "1.0.0", author);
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
await verify("lib.guide", "1.0.0", pkg);
const file = at("moved tool/renamed.mjs");
const direct = ["--artifact", file];
const standalone = await verify("guide", "1.0.0", direct);
const first = await verify("guide", "1.0.0", []);
assert.equal(standalone.location.entry, file);
assert.match(standalone.invocation, /renamed\.mjs.* s file$/);
assert.notEqual(first.location.entry, file);
assert.equal(first.location.environment, "embedded");
assert.equal(info("lib.guide", ...app, "--path", "text write").options.upper.description, "大写");
assert.equal(info("print", "--alias", "guide", "--kind", "action").examples[0].text, "1.0.0");
assert.throws(() => info("guide", "--path", "s gone"), { status: 1, stderr: /找不到子命令.*gone/ });
assert.throws(() => info("absent", "--kind", "action"), { status: 1, stderr: /未安装.*动作/ });
assert(!existsSync(at("home/executed")));
assert.match(run("outside", file, ["s", "file", "--help"]), /读取 1\.0\.0/);
assert.match(jr("outside", "guide", "s", "file", "--help"), /读取 1\.0\.0/);
assert(!existsSync(at("home/executed")));
assert.equal(jr("outside", "guide", "s", "file", join(first.resourceRoot, sample.path)), "1.0.0");
assert(existsSync(at("home/executed")));
const top = await readDescription(file, "guide", []);
const leaf = await readDescription(file, "guide", ["s", "file"]);
assert(top && leaf && top.bytes < leaf.bytes && leaf.bytes < top.total);
console.log("描述总字节、根读取字节、两级路径读取字节及记录数", top.total, top.bytes, leaf.bytes, leaf.records);

await rename(at("retired"), at("author"));
await build("2.0.0");
jr("consumer", "update", "--project", ".");
const next = await verify("lib.guide", "2.0.0", app);
assert.notEqual(next.location.entry, first.location.entry);
assert.equal(info("lib.guide", ...app, "--version", "lib@1.0.0", ...deep).location.entry, first.location.entry);
assert.equal(info("guide", ...deep).version, "1.0.0");
// 使用方未公开依赖动作；命令自身的绑定仍须按调用时选版，不借用默认锁或全局同名工具。
await put("consumer/jr.yaml", { plugins: { lib: "../feed/jr.yaml" }, exports: { cli: { "read <text>": "$lib.print" } } });
assert.equal(info("read", ...app).binding.version, "2.0.0");
assert.equal(info("read", ...app, "--version", "lib@1.0.0").binding.version, "1.0.0");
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
await put("legacy/fn.mjs", "export default () => 1;");
await buildShared({ file: at("legacy/jr.yaml"), args: [] }, { cli: { first: "both.mjs", second: "both.mjs" } });
const shared = info("second", "--artifact", at("legacy/dist/both.mjs"));
assert.equal(shared.location.invokedAs, "second");
assert.equal(shared.declaration.name, "second");
assert.equal(run("outside", shared.location.entry, [], shared.location.invokedAs), "1");
console.log("源码、插件包、移动后的独立制品、安装、选版、不可挂载、旧制品诊断与共用入口通过");
