// node tests/distribution/node-project.integration.ts <已准备的 JR 项目目录> [期望版本]
// PATH 提供 pnpm 11.9.0；pnpm_config_store_dir 和 pnpm_config_cache_dir 指向预热的离线副本。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtempDisposable, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { object } from "../../plugins/contracts/values.ts";

const [, , project, version, ...rest] = process.argv;
assert(project && !rest.length, "请指定一份已准备的 JR 项目目录，可选传入期望版本");
const pkg: unknown = JSON.parse(await readFile(resolve(project, "package.json"), "utf8"));
assert(object(pkg) && pkg.name === "just-run" && typeof pkg.version === "string" && pkg.version,
  "需要带版本的 just-run 项目");
if (version !== undefined) assert.equal(pkg.version, version, "准备目录中的 JR 版本不符");
assert(!existsSync(resolve(project, "node_modules")), "请提供未安装依赖的构建输出，不能复制作者依赖");

const windows = process.platform === "win32";
const pnpm = (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)
  .flatMap(dir => windows ? [join(dir, "node_modules/pnpm/bin/pnpm.mjs"), join(dir, "pnpm.exe")] : [join(dir, "pnpm")])
  .find(existsSync);
assert(pnpm, "请在 PATH 中提供 pnpm 11.9.0");
const store = process.env.pnpm_config_store_dir ?? process.env.PNPM_CONFIG_STORE_DIR ?? process.env.npm_config_store_dir;
const cache = process.env.pnpm_config_cache_dir ?? process.env.PNPM_CONFIG_CACHE_DIR ?? process.env.npm_config_cache_dir;
await using lab = await mkdtempDisposable(join(tmpdir(), "jr-node-project-"));
const root = await realpath(lab.path);
const at = (path: string) => join(root, path);
const app = at("app");
const home = at("home");
const system = windows ? join(process.env.SystemRoot!, "System32") : "/usr/bin:/bin";
const env = {
  PATH: [dirname(process.execPath), system].join(delimiter), SystemRoot: process.env.SystemRoot,
  HOME: home, USERPROFILE: home, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  TMPDIR: root, TMP: root, TEMP: root, JR_HOME: at("empty"),
};
const packEnv = {
  ...env, COREPACK_ENABLE_NETWORK: "0", COREPACK_ENABLE_AUTO_PIN: "0", COREPACK_ENABLE_PROJECT_SPEC: "0",
  pnpm_config_offline: "true", pnpm_config_ignore_scripts: "true", pnpm_config_ignore_pnpmfile: "true",
  pnpm_config_update_notifier: "false", pnpm_config_pm_on_fail: "ignore", pnpm_config_runtime_on_fail: "error",
  pnpm_config_store_dir: store ? resolve(store) : at("store"),
  pnpm_config_cache_dir: cache ? resolve(cache) : at("cache"),
};
function execute(cwd: string, env: NodeJS.ProcessEnv, file: string, args: string[], code = 0) {
  const { error, status, stdout, stderr } = spawnSync(file, args, {
    cwd, env, encoding: "utf8", windowsHide: true, timeout: 45_000,
  });
  if (error) throw error;
  const hint = args.includes("install") ? "；请核对离线存储 pnpm_config_store_dir 和元数据缓存 pnpm_config_cache_dir" : "";
  assert.equal(status, code, [file, ...args].join(" ") + hint + "\n" + stdout + stderr);
  if (code) {
    assert.equal(stdout, "");
    return stderr;
  }
  return stdout;
}

await mkdir(home);
await mkdir(app);
const runPnpm = (cwd: string, ...args: string[]) => pnpm.endsWith(".mjs")
  ? execute(cwd, packEnv, process.execPath, [pnpm, ...args])
  : execute(cwd, packEnv, pnpm, args);
assert.equal(runPnpm(root, "--version").trim(), "11.9.0");
// 只移动测试自己的副本，两个包都由 pnpm 最终选文件。
await cp(resolve(project), at("author/jr"), { recursive: true, verbatimSymlinks: true });
const plugin = at("author/reports");
await mkdir(join(plugin, "sql"), { recursive: true });
await writeFile(join(plugin, "package.json"), JSON.stringify({ name: "reports", version: "1.0.0", type: "module" }));
await writeFile(join(plugin, "jr.yaml"), `name: reports
version: ./package.json#/version
exports:
  cli:
    report:
      commands: {query: $query}
  actions:
    query: ./sql/index.js#run
    label: ./index.js#run
`);
await writeFile(join(plugin, "sql/query.sql"), "SELECT 1;");
await writeFile(join(plugin, "sql/index.js"), `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync("query-loaded", "yes");
export const run = () => readFileSync(new URL("./query.sql", import.meta.url), "utf8");`);
await writeFile(join(plugin, "index.js"), `import { writeFileSync } from "node:fs";
writeFileSync("label-loaded", "yes");
export const run = ({ text }) => "report:" + text;`);
for (const name of ["jr", "reports"]) {
  runPnpm(at("author/" + name), "pack", "--out", at(name + ".tgz"));
}
await rename(at("author"), at("retired"));
await writeFile(at("app/package.json"), JSON.stringify({
  private: true, dependencies: { [pkg.name]: "file:../jr.tgz", reports: "file:../reports.tgz" },
}));
const install = ["install", "--offline", "--ignore-scripts", "--ignore-workspace"];
runPnpm(app, ...install, "--lockfile-only");
runPnpm(app, ...install, "--frozen-lockfile", "--prod");
const requestRuntime = (runtime: string) => writeFile(at("app/jr.yaml"), JSON.stringify({
  runtime, plugins: { book: { package: "reports" } }, exports: { cli: { review: "book#cli/report" } },
}));
await requestRuntime(pkg.version);

function runFile(cwd: string, file: string, args: string[], code = 0) {
  return windows
    ? execute(cwd, env, join(system, "cmd.exe"), ["/d", "/c", relative(cwd, file), ...args], code)
    : execute(cwd, env, file, args, code);
}
// 不设置 JR_INVOKED_AS，由 pnpm 生成的两个本地入口选择命令环境。
function invoke(bin: "jr" | "global-jr", args: string[], cwd = app, code = 0) {
  return runFile(cwd, join(app, "node_modules/.bin", bin + (windows ? ".cmd" : "")), args, code);
}
const cli = (bin: "jr" | "global-jr", ...args: string[]) => invoke(bin, args);

// pnpm 的链接可指向虚拟存储，但不能借用消费项目外的作者副本。
async function inside(directory: string, path: string) {
  const file = await realpath(resolve(directory, path));
  assert(file.startsWith(directory + sep), "安装内容指向目录外：" + file);
  return file;
}
const host = join("node_modules", pkg.name);
const installed = await inside(app, host);
const identity = { name: pkg.name, version: pkg.version };
const installedPackage: unknown = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
assert.partialDeepStrictEqual(installedPackage, identity);
assert(object(installedPackage) && object(installedPackage.bin));
const manifest: unknown = JSON.parse(cli("global-jr", "inspect", "--in", host));
assert.partialDeepStrictEqual(manifest, identity);
assert(object(manifest) && object(manifest.plugins));
assert(!("commands" in manifest) && !("declarations" in manifest.plugins), "宿主不能恢复作者命令或开发绑定");
const bins = ["jr", "global-jr"] as const;
for (const bin of bins) {
  const entry: unknown = installedPackage.bin[bin];
  assert(typeof entry === "string");
  const check: unknown = JSON.parse(invoke(bin, ["check"], bin === "jr" ? root : app));
  assert.partialDeepStrictEqual(check, { ok: true, jr: pkg.version, node: process.versions.node });
  assert(object(check) && typeof check.entry === "string" && isAbsolute(check.entry) && typeof check.readme === "string");
  assert.equal(await realpath(check.entry), await inside(installed, entry));
  assert.equal(await realpath(check.readme), join(installed, "README.md"));
}
const skill = cli("global-jr", "skill");
assert.equal(skill, await readFile(resolve(import.meta.dirname, "../../skills/just-run/SKILL.md"), "utf8"));
const manuals = new Set(Array.from(skill.matchAll(/`((?:docs|packages|plugins)\/[^\s`]+\.md)`/g), match => match[1]));
assert(manuals.size, "Skill 缺少随版文档入口");
for (const manual of ["README.md", ...manuals]) {
  const file = await inside(installed, manual);
  assert((await readFile(file, "utf8")).trim(), "随版说明为空：" + manual);
}

const hits: unknown = JSON.parse(cli("global-jr", "search", "label", "--in", ".", "--kind", "action"));
assert(Array.isArray(hits) && hits.length === 1);
const [hit] = hits;
assert.partialDeepStrictEqual(hit, {
  alias: "book", name: "label", kind: "action", file: await inside(app, "node_modules/reports/jr.yaml"),
});
const detail: unknown = JSON.parse(cli("global-jr", "show", hit.name, "--from", hit.alias, "--kind", hit.kind, "--in", "."));
assert.partialDeepStrictEqual(detail, { name: "book.label", provider: "reports", version: "1.0.0" });
assert(!existsSync(at("app/label-loaded")), "搜索和点查不能加载选中的动作");
await writeFile(at("app/request.yaml"), "run: {$book.label: {text: daily}}\n");
assert.deepEqual(JSON.parse(cli("global-jr", "run", "request.yaml")), [{ id: "default", result: "report:daily" }]);
assert(existsSync(at("app/label-loaded")));

// 从消费方按普通包的公开路径绑定工具，不依赖 pnpm 虚拟存储的布局。
const provider = (name: string) => join(installed, "plugins", name, "jr.yaml");
const binding = (name: string) => "../node_modules/just-run/plugins/" + name + "/jr.yaml";
await mkdir(at("app/tools"));
await writeFile(at("app/tools/jr.yaml"), JSON.stringify({
  version: "1.2.3",
  plugins: { make: binding("distribution"), manage: binding("manager"), query: binding("declarations") },
}));
await writeFile(at("app/tools.json"), JSON.stringify({ tasks: [
  { id: "version", run: { "$make.version": { directory: "tools" } } },
  { id: "show", run: { "$manage.show": { in: "tools", from: "make", name: "build", kind: "action" } } },
  { id: "refs", run: { "$query.references": { file: join(installed, "jr.yaml") } } },
] }));
const tools: unknown = JSON.parse(cli("global-jr", "run", "--in", "tools", "tools.json"));
assert(Array.isArray(tools) && tools.length === 3);
assert.partialDeepStrictEqual(tools, [
  { id: "version", result: { version: "1.2.3" } },
  { id: "show", result: { name: "make.build", provider: "jr-builder", kind: "action", version: pkg.version } },
  { id: "refs", result: [{ field: "/plugins/builder", phase: "runtime", path: provider("distribution") }] },
]);
const refs: unknown = tools[2].result;
assert(Array.isArray(refs));
assert.deepEqual(refs.filter(ref => ref.phase === "dev" || ref.path === provider("declarations")), []);

// 同一工作目录和宿主，只换 JR_HOME。两个全局环境和本地项目都有同名命令。
for (const name of ["daily", "trial"]) {
  await mkdir(at(name));
  await writeFile(at(name + "/jr.yaml"), "exports: {cli: {review: {commands: {query: ./global.mjs}}}}\n");
  await writeFile(at(name + "/global.mjs"), "export default () => " + JSON.stringify(name) + ";");
}
env.JR_HOME = at("daily");
assert.equal(cli("global-jr", "review", "query"), "daily");
env.JR_HOME = at("trial");
assert.equal(cli("global-jr", "review", "query"), "trial");
assert(!existsSync(at("app/query-loaded")), "查询、调用 label 和全局命令不应初始化本地 SQL 模块");
// 同一个安装入口、同一挂载，只改变使用方要求；单凭 check 和成功调用不能发现跳过校验。
const incompatible = pkg.version === "0.1.0" ? "0.2.0" : "0.1.0";
await requestRuntime(incompatible);
const reason = invoke("jr", ["review", "query"], app, 1);
assert(reason.includes("jr.yaml runtime") && reason.includes(incompatible) && reason.includes("当前 " + pkg.version), reason);
assert(!existsSync(at("app/query-loaded")), "拒绝必须早于 SQL 模块初始化");
await requestRuntime(pkg.version);
assert.equal(cli("jr", "review", "query"), "SELECT 1;");
assert(existsSync(at("app/query-loaded")), "本地挂载命令应加载 SQL 模块");

// 宿主是上面安装的普通包，短命令来自全局源码。项目自己的 exec 也能成功退出。
await mkdir(at("stamp"));
await writeFile(at("stamp/jr.yaml"), "name: stamp\nexports: {cli: {stamp: ./main.mjs}}\n");
await writeFile(at("stamp/main.mjs"), 'console.log("ok global stamp");');
await writeFile(at("app/exec.mjs"), `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./exec-selected", import.meta.url), "yes");
console.log("local exec selected");`);
const marker = at("app/exec-selected");
await writeFile(at("app/jr.yaml"), "exports: {cli: {exec: ./exec.mjs}}\n");
assert.equal(cli("jr", "exec", "--from", "ink", "--", "stamp").trim(), "local exec selected");
assert(existsSync(marker));
await unlink(marker);
const local = at("local-only");
await mkdir(local);
await writeFile(join(local, "jr.yaml"), "exports: {cli: {local: ./local.mjs}}\n");
await writeFile(join(local, "local.mjs"), 'console.log("local");');
for (const bin of bins) {
  env.JR_HOME = at(bin + "-home");
  await mkdir(env.JR_HOME);
  await writeFile(join(env.JR_HOME, "jr.yaml"), "plugins: {ink: ../stamp/jr.yaml}\n");
  const link: unknown = JSON.parse(invoke(bin, ["link", "stamp"], root));
  assert(object(link) && typeof link.file === "string");
  assert.equal(link.file, join(env.JR_HOME, "bin", windows ? "stamp.cmd" : "stamp"));
  // 调用者不提供绑定，短命令必须自行选回建链的 Home。
  env.JR_HOME = at("empty");
  for (const cwd of [root, app, local]) {
    const output: string = runFile(cwd, link.file, []).trim();
    assert(!existsSync(marker), bin + " 创建的短命令触发了项目 exec");
    assert.equal(output, "ok global stamp", bin + " 创建的短命令在 " + cwd + " 选错提供方");
  }
}
console.log(pkg.name + "@" + pkg.version + "：离线生产恢复、版本与资料、双入口与 Home、全局短命令、搜索点查、工具改名绑定、动作和挂载资源通过。");
