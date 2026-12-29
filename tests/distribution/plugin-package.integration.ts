// node tests/distribution/plugin-package.integration.ts：只用本地压缩包、临时项目和隔离的 pnpm 存储。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isStringArray, object, type Json } from "../../plugins/contracts/model.ts";
import { readPackedManifestBytes, runPnpm } from "../../plugins/pnpm/pnpm.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr packages-"));
const at = (path: string) => join(lab.path, path);
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: at("home"), HOME: lab.path, USERPROFILE: lab.path,
  TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
};
process.env = env;
function node(dir: string, args: string[], as = "", input?: string) {
  return execFileSync(process.execPath, args, {
    cwd: at(dir), env: { ...env, JR_INVOKED_AS: as }, input, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  }).trim();
}
const global = (dir: string, ...args: string[]) => node(dir, [cli, ...args], "global-jr");
const put = (file: string, data: unknown) => writeFile(at(file), typeof data === "string" ? data : JSON.stringify(data));
for (const dir of ["text", "stamp", "app"]) await mkdir(at(dir));
await put("text/package.json", { name: "@audit/text", version: "1.0.0", main: "index.mjs" });
await put("text/index.mjs", "export default s => s.trim().toUpperCase();");
await runPnpm(at("text"), ["pack", "--out", at("text.tgz")]);

const pkg = {
  name: "stamp", version: "1.0.0", type: "module", files: ["jr.yaml", "act.ts", "input.json"],
  dependencies: { "@audit/text": "file:../text.tgz" }, scripts: { prepack: "exit 1" },
};
await put("stamp/package.json", pkg);
const provider = {
  name: "stamp", version: "./package.json#/version", defaultAction: "route", resources: { call: "./prepare.mjs" },
  exports: {
    cli: { stamp: { commands: {
      "echo <text>": "$echo", "read <file>": "./act.ts#read", guide: "./act.ts#guide",
    } } },
    actions: {
      echo: { module: "./act.ts#echo", schema: "./input.json" },
      route: { module: "./act.ts#route", callbacks: { "/via": { schema: { type: "string" }, resultSchema: { type: "string" } } } },
    },
  },
};
await put("stamp/jr.yaml", provider);
await put("stamp/input.json", { type: "object", properties: { text: { type: "string", minLength: 1 } } });
await put("stamp/prepare.mjs", 'export default ({version}) => ({"guide.txt": {content: version}});');
await put("stamp/act.ts", [
  'import normalize from "@audit/text";',
  'import {readFileSync} from "node:fs";',
  'import {text} from "node:stream/consumers";',
  "export const echo = ({text}: {text: string}) => normalize(text);",
  "export const route = ({via, text}, ctx) => ctx.call(via, normalize(text));",
  'export async function read({file}, {cli}) {',
  '  if (file !== "-") throw new Error("stdin only");',
  '  return normalize(await text(cli.stdin()));',
  '}',
  'export const guide = () => readFileSync(new URL("./guide.txt", import.meta.url), "utf8");',
].join("\n"));
global("stamp", "install", "--in", ".");
await put("app/package.json", { name: "review", version: "1.0.0", private: true });
await put("app/offline.mjs", 'export const a = s => "a:" + s; export const b = s => "b:" + s; export const invalid = () => 42;');
const consumer = (lib: unknown) => put("app/jr.yaml", {
  name: "review", version: "1.0.0", description: "组合",
  plugins: { lib, a: "./offline.mjs#a", b: "./offline.mjs#b", invalid: "./offline.mjs#invalid" },
  exports: { cli: { review: { commands: { check: "lib#cli/stamp", send: "./route.yaml" } } } },
});
await put("app/route.yaml", 'run: {$lib: {text: " hello ", via: {$a: {}}}}');
await put("app/other.yaml", 'run: {$lib.route: {text: " hello ", via: {$b: {}}}}');
await put("app/invalid.yaml", 'run: {$lib: {text: " hello ", via: {$invalid: {}}}}');
function verify() {
  const run = (...args: string[]) => node("app", [cli, "review", "check", ...args]);
  assert.match(run("echo", "--help"), /review check echo <text>/);
  assert.equal(run("echo", " hello "), "HELLO");
  assert.throws(() => run("echo", ""), { status: 1, stderr: /schema 校验失败/ });
  assert.deepEqual(JSON.parse(global("app", "run", "route.yaml")), [{ id: "default", result: "a:HELLO" }]);
  assert.deepEqual(JSON.parse(global("app", "run", "other.yaml")), [{ id: "default", result: "b:HELLO" }]);
  assert.throws(() => global("app", "run", "invalid.yaml"), { status: 1, stderr: /回调返回.*resultSchema/ });
}
await consumer("../stamp/jr.yaml");
verify();
const saved = await readFile(at("app/package.json"));
await put("stamp/jr.yaml", { ...provider, resources: ["./package.json"] });
assert.throws(() => global("app", "build", "."), { status: 1, stderr: /独立输出目录/ });
assert.deepEqual(await readFile(at("app/package.json")), saved);
// 提供方即使没有 resources，也不能作为消费项目的输出目录。
await put("stamp/jr.yaml", { ...provider, resources: undefined });
assert.throws(() => global("app", "build", "../stamp"), { status: 1, stderr: /stamp.*独立输出目录/ });
assert(!existsSync(at("stamp/review.mjs")));
await put("stamp/jr.yaml", provider);
global("stamp", "pack", "../stamp.tgz");
assert.equal(await readFile(at("stamp/jr.yaml"), "utf8"), JSON.stringify(provider));
assert(!existsSync(at("stamp/guide.txt")));
await put("stamp/package.json", { ...pkg, files: ["jr.yaml", "input.json"] });
assert.throws(() => global("stamp", "pack", "../broken.tgz"), { status: 1, stderr: /缺少.*act\.ts/ });
assert(!existsSync(at("broken.tgz")));
await rename(at("stamp"), at("retired"));
await consumer({ package: "stamp" });
global("app", "add", "../stamp.tgz", "--in", ".");
verify();
assert.equal(node("app", [cli, "review", "check", "guide"]), "1.0.0");
assert(!existsSync(at("app/node_modules/stamp/prepare.mjs")));
// 组合本身也能作为普通包转交，不能在其中固化上一台机器的提供方地址。
global("app", "pack", "../review.tgz");
global("app", "build", "../out");
global("app", "publish", "../out", "../feed");
await rename(at("out"), at("alone"));
await rename(at("app"), at("retired-app"));
await mkdir(at("next"));
await put("next/package.json", { private: true });
await put("next/jr.yaml", "plugins: {suite: {package: review}}\nexports: {cli: {inspect: suite#cli/review}}");
global("next", "add", "../review.tgz", "--in", ".");
assert.equal(node("next", [cli, "inspect", "send"]), "a:HELLO");
assert.equal(node("next", [cli, "inspect", "check", "guide"]), "1.0.0");
assert.equal(node("alone", ["review.mjs", "send"]), "a:HELLO");
assert.equal(node("alone", ["review.mjs", "check", "guide"]), "1.0.0");
assert.equal(node("alone", ["review.mjs", "check", "read", "-"], "", " hello "), "HELLO");
await put("retired-app/offline.mjs", 'import missing from "missing-lib"; export const a = missing;');
assert.throws(() => global("retired-app", "build", "../broken"), { status: 1, stderr: /missing-lib/ });

// 复用已验收的输出目录；缺件或无法安全迁移时不能损坏上一版。
await mkdir(at("probe/lib"), { recursive: true });
await put("probe/package.json", { name: "probe", version: "1.0.0", files: ["jr.yaml", "act.ts", "lib"] });
await put("probe/jr.yaml", "resources: [./lib/guide.txt]\nexports: {cli: {review: {call: ./act.ts}}}");
await put("probe/lib/guide.txt", "guide");
await put("probe/config.json", { ok: true });
await put("probe/lib/impl.ts", 'export default () => new URL("./guide.txt", import.meta.url).pathname;');
for (const [code, reason] of [
  ['export { default } from "./lib/impl.ts";', /impl\.ts.*import\.meta/],
  ['import {createRequire} from "node:module"; const load = createRequire(import.meta.url); export default () => load("./config.json");', /createRequire/],
  ['export default name => import(name);', /动态 import/],
  ['export default name => require(name);', /动态 require/],
  ['export default () => require.resolve("./lib/impl.ts");', /require\.resolve/],
] as const) {
  await put("probe/act.ts", code);
  assert.throws(() => global("probe", "build", "../alone"), { status: 1, stderr: reason });
  assert.throws(() => global("probe", "pack", "../broken.tgz"), { status: 1, stderr: reason });
}
assert(!existsSync(at("broken.tgz")));
assert.equal(node("alone", ["review.mjs", "check", "guide"]), "1.0.0");

// 让 Bun 先解析值导入再裁掉未使用的常量；完全没引用的 TS 导入可能在解析前就被擦除。
const original = "export const value = 1;";
await put("probe/lib/review.mjs", original);
await put("probe/act.ts", 'import { value } from "./lib/review.mjs"; const unused = value; export default () => 5;');
await put("probe/jr.yaml", "exports: {cli: {review: {call: ./act.ts}}}");
global("probe", "build", "../safe");
const report: unknown = JSON.parse(await readFile(at("safe/build.json"), "utf8"));
assert(object(report) && object(report.files) && object(report.files["review.mjs"]));
const { inputs } = report.files["review.mjs"];
assert(isStringArray(inputs) && inputs.includes("act.ts") && !inputs.includes("lib/review.mjs"));
// 即使不再出现在制品输入中，源文件也不能被同名制品覆盖。
assert.throws(() => global("probe", "build", "lib"), { status: 1, stderr: /review\.mjs.*独立输出目录/ });
assert.equal(await readFile(at("probe/lib/review.mjs"), "utf8"), original);

// pack 的暂存目录在项目外，但最终的包文件仍可能落入递归收集的资源目录。
await put("probe/jr.yaml", "resources: [./lib/]\nexports: {cli: {review: {call: ./act.ts}}}");
assert.throws(() => global("probe", "pack", "lib/out/fixture.tgz"), { status: 1, stderr: /资源目录包含输出目录/ });
assert(!existsSync(at("probe/lib/out")));

// 在隔离环境中加载构建动作，清单改写的对照不必逐次启动 CLI。
const { artifact } = await import("@just-run/build/artifact");
const { readAll } = await import("@just-run/declarations/manifest");
const out = at("probe.tgz");
async function rejectPack(reason: RegExp) {
  await assert.rejects(artifact({ target: "pack", directory: at("probe"), out }), reason);
  await assert.rejects(lstat(out), { code: "ENOENT" });
}

// 子项目移除作者命令时会展开声明，同时还要为片段挂载保留 defs。
await put("probe/package.json", { name: "probe", version: "1.0.0", files: ["jr.yaml", "lib/child.yaml", "lib/pass.yaml"] });
await put("probe/lib/pass.yaml", "run: {$input: {}}");
const actions = { pass: "./lib/pass.yaml" };
const plugins = { child: "./lib/child.yaml" };
const commands = { check: "./pass.yaml" };
await put("probe/jr.yaml", { plugins, exports: { actions } });
await put("probe/lib/child.yaml", { commands, defs: { label: "文".repeat(175_000) }, description: "$/defs/label" });
await rejectPack(/lib[\\/]child\.yaml.*包内清单.*1 MiB/);
// 每个数组元素的路径都含长键，改写后还要检查不再被引用的 defs.data。
await put("probe/lib/child.yaml", {
  defs: { data: { ["x".repeat(6_400)]: Array(1_000).fill(0) } },
  $merge: [{ $ref: "#/defs/data" }, { commands }],
});
await rejectPack(/lib[\\/]child\.yaml.*包内清单.*清单展开超限/);

// 根清单没有改写，但子清单已经移除了根动作引用的字段。
await put("probe/lib/child.yaml", { commands });
await put("probe/jr.yaml", { plugins, exports: { actions: { pass: "./lib/child.yaml#/commands/check" } } });
assert.equal((await readAll(at("probe/jr.yaml"))).actions.pass, actions.pass);
await rejectPack(/jr\.yaml.*包内清单.*lib[\\/]child\.yaml.*引用不存在.*#\/commands\/check/);

// 64 层数组只需 8192 个数，pnpm 逐层缩进后就超过 1 MiB。
let metadata: Json = Array<number>(8192).fill(0);
for (let depth = 1; depth < 64; depth++) metadata = [metadata];
await put("probe/package.json", {
  name: "probe", version: "1.0.0", files: ["jr.yaml", "sub.yaml", "lib/pass.yaml", "lib/meta.json"], metadata,
  request: "./lib/pass.yaml",
});
await put("probe/lib/meta.json", { v: "../package.json#/version" });
// 正文只取片段的说明，只有按命令挂载时才会读到包清单。归档重排后仍须复核这次读取。
await put("probe/jr.yaml", { plugins: { child: "./sub.yaml" }, exports: { cli: { tool: "child#/defs/run" } } });
await put("probe/sub.yaml", {
  description: "$/defs/run/description", defs: { run: { description: "示例", call: "./package.json#/request" } },
});
await rejectPack(/sub\.yaml.*package\.json.*数据文件读取超限/);

await put("probe/jr.yaml", { plugins: { child: "./sub.yaml" }, exports: { actions } });
const sub = { commands: { check: "./lib/pass.yaml" }, version: "1.0.0" };
// 改写后仅未用的 defs.v 仍间接读取包清单。作者目录可读，归档原文不可用作 JR 数据。
await put("probe/sub.yaml", { ...sub, defs: { v: "./lib/meta.json#/v" }, version: "$/defs/v" });
assert.equal((await readAll(at("probe/sub.yaml"))).version, sub.version);
assert.throws(() => global("probe", "pack", out), {
  status: 1, stderr: /sub\.yaml.*包内清单.*meta\.json#\/v.*package\.json.*数据文件读取超限/,
});
await assert.rejects(lstat(out), { code: "ENOENT" });
// 同一条命令、同一份包元数据，只把间接引用换成直接声明，核对实际归档的大小。
await put("probe/sub.yaml", sub);
global("probe", "pack", out);
assert((await readPackedManifestBytes(out)).byteLength > 1024 * 1024);

// 选取 Node 根入口会把 exports 从路径改为子路径表。分别让动作和挂载命令读取这个指针。
const { runRequest } = await import("../../plugins/local/requests.ts");
const { commandTree } = await import("@just-run/declarations/discovery");
const { runStructuredCommand } = await import("../../plugins/local/command.ts");
const selection = {
  target: "pack", directory: at("selection"), out: at("selection.tgz"),
  entries: { actions: ["run"], cli: ["tool"], modules: ["."] },
};
await mkdir(selection.directory);
await put("selection/package.json", { name: "selection", version: "1.0.0", exports: "./pass.mjs", main: "./pass.mjs" });
await put("selection/run.yaml", "run: {$child.pass: {}}");
await put("selection/pass.mjs", 'export default () => "passed";');
await put("invoke.yaml", "run: {$run: {}}");
const invokeRun = (directory: string) => runRequest(at("invoke.yaml"), join(directory, "jr.yaml"), {});
const mountTool = (tool: string) => put("selection/jr.yaml", {
  plugins: { child: "./sub.yaml" }, exports: { actions: { run: "./run.yaml" }, cli: { tool } },
});
const declarePass = (module: string) => put("selection/sub.yaml", {
  exports: { actions: { pass: { module } } },
  defs: { snippet: { call: "./package.json#/exports" }, stable: { call: "./package.json#/main" } },
});
async function checkTool(directory: string) {
  const tool = await commandTree(await readAll(join(directory, "jr.yaml")), "tool");
  const result = await runStructuredCommand(tool, []);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "passed");
}
await mountTool("child#/defs/stable");
await declarePass("./package.json#/exports");
assert.equal(await invokeRun(selection.directory), "passed");
await assert.rejects(artifact(selection), error => {
  assert(error instanceof Error);
  assert.match(error.message, /sub\.yaml.*包内清单/);
  assert.match(error.message, /声明|引用/);
  assert.match(error.message, /改变|变化|变更|不一致/);
  return true;
});
await assert.rejects(lstat(selection.out), { code: "ENOENT" });

// 动作和清单正文都保持有效，只有单独挂载的片段会把对象当作 call。
await declarePass("./package.json#/main");
await mountTool("child#/defs/snippet");
await checkTool(selection.directory);
await assert.rejects(artifact(selection), { message: /sub\.yaml|defs[./]snippet/ });
await assert.rejects(lstat(selection.out), { code: "ENOENT" });

// 保留未挂载的 snippet，改挂仍指向同一模块的 stable。移走源码后调用两个公开入口。
await mountTool("child#/defs/stable");
await artifact(selection);
await rename(selection.directory, at("retired-selection"));
await mkdir(at("unpacked"));
execFileSync("tar", ["-xzf", selection.out, "-C", at("unpacked")], { timeout: 15_000, windowsHide: true });
assert.equal(await invokeRun(at("unpacked/package")), "passed");
await checkTool(at("unpacked/package"));
console.log("源码与包的挂载、帮助、动作、回调和校验一致；脱离作者目录的资源、固定组合、命令读取管道与缺件诊断通过。");
