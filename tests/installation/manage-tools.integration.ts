// node tests/installation/manage-tools.integration.ts：只使用临时项目、本地目录包和隔离的 pnpm 存储。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { parse } from "yaml";
import { object } from "../../plugins/contracts/model.ts";
import { runPnpm } from "../../plugins/pnpm/pnpm.ts";
import { helpExamples } from "../support/help.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr tools-"));
const at = (path: string) => join(lab.path, path);
const windows = process.platform === "win32";
const bin = at("home/bin");
const link = (name: string) => join(bin, name + (windows ? ".cmd" : ""));
const read = (path: string) => readFile(at(path), "utf8");
async function put(path: string, value: unknown) {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), typeof value === "string" ? value : JSON.stringify(value));
}

const env = {
  HOME: lab.path, USERPROFILE: lab.path, JR_HOME: at("home"), SystemRoot: process.env.SystemRoot,
  TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path, LOCALAPPDATA: at("local"), APPDATA: at("roaming"),
  XDG_CACHE_HOME: at("cache"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  XDG_CONFIG_HOME: at("config"), PNPM_CONFIG_OFFLINE: "true", PNPM_CONFIG_STORE_DIR: at("store"), CI: "true",
};
let path = dirname(process.execPath);
const other = at("caller");
await mkdir(other);
for (const name of ["jr", "global-jr"]) {
  await writeFile(join(other, name + (windows ? ".cmd" : "")),
    windows ? "@echo wrong host\r\n" : "#!/bin/sh\necho wrong host\n", { mode: 0o755 });
}
function run(args: string[], error?: RegExp, as = "global-jr") {
  const linked = as === "short";
  const command = linked ? windows ? process.env.ComSpec! : link(args[0]) : process.execPath;
  const argv = linked ? windows ? ["/d", "/c", args[0] + ".cmd", ...args.slice(1)] : args.slice(1) : [cli, ...args];
  const result = spawnSync(command, argv, {
    cwd: at("app"), encoding: "utf8", windowsHide: true, timeout: 45_000,
    env: {
      ...env, JR_INVOKED_AS: as, JR_HOME: linked ? other : env.JR_HOME,
      PATH: [...(linked ? [other] : []), bin, path, ...(windows ? [] : ["/bin"])].join(delimiter),
    },
  });
  if (result.error) throw result.error;
  const context = as + " " + args.join(" ") + "\n" + result.stderr;
  assert.equal(result.status, error ? 1 : 0, context);
  if (error) {
    assert.equal(result.stdout, "", context);
    assert.match(result.stderr, error, context);
  }
  return result.stdout.trim();
}
const short = (name: "stamp" | "show", ...args: string[]) => run([name, ...args], undefined, "short");
const script = (value: number) => `console.log(JSON.stringify({
  provider: ${value}, args: process.argv.slice(2), cwd: process.cwd(), cli: process.env.JR_CLI,
}));`;
const manifest = { name: "stamp", version: "1.0.0", exports: { cli: { stamp: "./main.mjs" } } };
await put("app/jr.yaml", "# keep\nplugins: {}\n");
const cwd = await realpath(at("app"));
function checkShort(cli: "stamp" | "show", provider: number) {
  const args = ["two words", "--", "-1"];
  assert.deepEqual(JSON.parse(short(cli, ...args)), { provider, args, cwd, cli });
}
await put("stamp/jr.yaml", manifest);
await put("stamp/main.mjs", script(0));
run(["add", "../stamp", "--in", "."]);
run(["add", "../stamp"]);
assert(!existsSync(link("stamp")));
assert(!existsSync(at("home/package.json")));
assert.partialDeepStrictEqual(JSON.parse(run(["link", "stamp"])), { inPath: true });
for (const value of [1, 2]) {
  await put("stamp/main.mjs", script(value));
  const expected = { provider: value, args: ["two words"], cwd };
  assert.partialDeepStrictEqual(JSON.parse(run(["exec", "--in", ".", "--from", "stamp", "--", "stamp", "two words"])), expected);
  assert.partialDeepStrictEqual(JSON.parse(run(["stamp", "two words"])), expected);
  checkShort("stamp", value);
}
await put("second/jr.yaml", { ...manifest, description: "同名作者", resources: { call: "./trap.mjs" } });
run(["use", "../second"], /其他来源/);
assert(!existsSync(at("home/authors")), "冲突的作者目录不应开始构建");
await put("second/jr.yaml", { ...manifest, name: "second", exports: { cli: {
  "stamp <text>": { call: "./main.mjs", example: { text: "two words" } },
} } });
await put("second/main.mjs", 'export default ({text}) => "3:" + text;');
await put("stamp/jr.yaml", { defaultAction: "echo", exports: { actions: { echo: "./echo.mjs" } } });
await put("stamp/echo.mjs", 'export default () => "OK";');
run(["add", "../second"]);
assert(!existsSync(link("stamp")), "新工具不能继承旧工具的同名部署");
run(["link", "stamp"]);
const help = short("stamp", "--help=cli");
assert.match(help, /^用法：stamp <text>/);
assert.deepEqual(helpExamples(help), ['stamp "two words"']);
assert.equal(short("stamp", "two words"), "3:two words");
run(["remove", "second"]);
const app = await read("app/jr.yaml");
await put("app/jr.yaml", app + "exports: {cli: {talk: $stamp}}\n");
run(["remove", "stamp", "--in", "."], /\$stamp/);
assert.equal(run(["talk"], undefined, "jr"), "OK");
await put("stamp/jr.yaml", manifest);
run(["link", "stamp"]);
await rename(at("stamp"), at("moved"));
run(["stamp"], /stamp.*jr\.yaml/);
run(["remove", "stamp"]);
assert(!existsSync(link("stamp")));
assert.match(await read("app/jr.yaml"), /# keep/);
console.log("纯 JR 源码不依赖包管理器；项目、全局和独立命令跟随两次同版修改，断链后可撤销。");

for (const [dir, version] of [["one", 1], ["two", 2]] as const) {
  await put(dir + "/package.json", { name: "@lab/tool", version: version + ".0.0" });
  await put(dir + "/jr.yaml", { ...manifest, name: "tool", exports: { cli: { show: "./main.mjs" } } });
  await put(dir + "/main.mjs", script(version));
}
// 默认别名与私有发行源重名时，必须在查找 pnpm 或访问其他来源之前停止。
const privateRef = "plugins: {tool: {project: stamp, source: private}}\n";
await put("app/jr.yaml", privateRef);
run(["add", "../one", "--in", "."], /tool.*别名/);
run(["install", "tool", "--in", ".", "--source", "local"], /--source.*private/);
assert.equal(await read("app/jr.yaml"), privateRef);
assert(!existsSync(at("app/package.json")));
path = process.env.PATH!;
await put("app/package.json", { private: true });
process.env = { ...env, PATH: path, ComSpec: process.env.ComSpec };
await runPnpm(at("one"), ["pack", "--out", at("candidate.tgz")]);
const metadata = async () => {
  const { ino, mtimeNs } = await stat(at("app/package.json"), { bigint: true });
  return { ino, mtimeNs };
};
const original = await metadata();
run(["add", "../candidate.tgz", "--in", "."], /tool.*别名/);
assert.deepEqual(await metadata(), original);
assert.equal(await read("app/jr.yaml"), privateRef);
assert(!existsSync(at("app/pnpm-lock.yaml")));
assert(!existsSync(at("app/node_modules")));
await put("one/echo.mjs", 'export default () => "OK";');
await put("one/jr.yaml", { version: "3.1.0", exports: { cli: { show: "./main.mjs" }, actions: { echo: "./echo.mjs" } } });
const consumer = "plugins: {lib: {package: '@lab/tool', dev: true}} # keep\n";
await put("app/jr.yaml", consumer);
run(["add", "../one", "--in", "."]);
assert.equal(await read("app/jr.yaml"), consumer);
const checkLocal = () => assert.partialDeepStrictEqual(
  JSON.parse(run(["exec", "--in", ".", "--from", "lib", "--", "show", "x"])), { provider: 1, args: ["x"], cwd },
);
checkLocal();
await put("app/jr.yaml", consumer + "exports: {cli: {talk: $lib.echo}}\n");
run(["add", "../two", "--in", "."], /\$lib\.echo/);
assert.equal(run(["talk"], undefined, "jr"), "OK");
run(["--version", "lib@1.0.0", "talk"], /pnpm.*--version/, "jr");
// 新版保留具名动作，但新增的默认入口会占用使用方已有的 lib 动作。
await put("two/echo.mjs", 'export default () => "NEW";');
await put("two/jr.yaml", { defaultAction: "echo", exports: { actions: { echo: "./echo.mjs" } } });
await put("app/local.mjs", 'export default () => "LOCAL";');
await put("app/jr.yaml", consumer + "exports: {actions: {lib: ./local.mjs}, cli: {talk: $lib.echo}}\n");
run(["add", "../two", "--in", "."], /冲突.*lib/);
assert.equal(run(["talk"], undefined, "jr"), "OK");
await put("app/jr.yaml", consumer);
assert.partialDeepStrictEqual(JSON.parse(run(["deps", "lib", "--in", "."])), {
  alias: "lib", source: "pnpm:@lab/tool", version: "3.1.0", packageVersion: "1.0.0",
});
// 查询不能暗中补装；显式冻结恢复后才应重新得到原目录包。
const lock = await read("app/pnpm-lock.yaml");
await rename(at("app/node_modules"), at("offline-modules"));
run(["deps", "lib", "--in", "."], /@lab\/tool.*未安装/);
assert(!existsSync(at("app/node_modules")));
run(["install", "--in", ".", "--frozen-lockfile"]);
assert.equal(await read("app/pnpm-lock.yaml"), lock);
checkLocal();
assert(!existsSync(at("app/jr.lock")));
run(["exec", "--in", ".", "--version", "1.0.0", "--from", "lib", "--", "show"], /pnpm.*--version/);
await put("empty/package.json", { private: true });
run(["add", "../one", "--in", "../empty"]);
const created: unknown = parse(await read("empty/jr.yaml"));
assert(object(created));
assert.deepEqual(created.plugins, { tool: { package: "@lab/tool" } });
run(["add", "../one"]);
assert(!existsSync(link("show")));
run(["link", "show"]);
checkShort("show", 1);
const snapshot = () => Promise.all([
  read("home/jr.yaml"), read("home/package.json"), read("home/pnpm-lock.yaml"), readFile(link("show"), "utf8"),
]);
const saved = await snapshot();
run(["install", "tool", "--source", "local"], /--source/);
run(["use", "tool"], /package|pnpm/);
assert.deepEqual(await snapshot(), saved);
await put("two/jr.yaml", { exports: { cli: { show: "./missing.mjs" } } });
run(["add", "../two"], /missing\.mjs/);
assert.deepEqual(await snapshot(), saved);
checkShort("show", 1);
await put("two/jr.yaml", { exports: { cli: { show: "./main.mjs" } } });
const upgraded: unknown = JSON.parse(run(["add", "../two"]));
assert(object(upgraded) && !("plugins" in upgraded));
assert.partialDeepStrictEqual(upgraded.packages, [{ name: "@lab/tool", previousVersion: "1.0.0", version: "2.0.0" }]);
assert.partialDeepStrictEqual(upgraded.tools, [{ alias: "tool", commands: ["show"] }]);
checkShort("show", 2);
checkLocal();
run(["unlink", "show"]);
assert(!existsSync(link("show")));
run(["link", "show"]);
run(["remove", "tool"]);
assert(!existsSync(link("show")));
assert(!existsSync(at("home/node_modules/@lab/tool")));
const removed: unknown = parse(await read("home/jr.yaml"));
assert(object(removed));
assert.deepEqual(removed.plugins, {});
console.log("目录包按别名接入、冻结恢复、拒绝来源冲突、换版失败回滚、短命令跟随换版和移除通过。");
