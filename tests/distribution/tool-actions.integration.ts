// node tests/distribution/tool-actions.integration.ts <完整构建目录>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { access, copyFile, cp, mkdir, mkdtempDisposable, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { object } from "../../plugins/contracts/model.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { clientPackages } from "../support/client-packages.ts";

if (!process.argv[2]) throw new Error("请指定独占的完整构建目录");
const dist = resolve(process.argv[2]);
await using sandbox = await mkdtempDisposable(join(tmpdir(), "jr-tool-actions-test-"));
const base = sandbox.path;
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: base, USERPROFILE: base,
  JR_HOME: join(base, "home"), TMPDIR: base, TEMP: base, TMP: base,
  APPDATA: join(base, "config"), LOCALAPPDATA: join(base, "cache"),
  XDG_CONFIG_HOME: join(base, "config"), XDG_CACHE_HOME: join(base, "cache"),
  XDG_DATA_HOME: join(base, "data"), XDG_STATE_HOME: join(base, "state"),
  pnpm_config_offline: "true", pnpm_config_store_dir: join(base, "store"), COREPACK_ENABLE_NETWORK: "0",
};
const tool = join(base, "tool");
const author = join(base, "author");
const consumer = join(base, "consumer");
const profile = join(base, "profile");
const profileText = "# isolated profile\n";
const bin = join(env.JR_HOME, "bin");
await Promise.all([tool, author, consumer].map(path => mkdir(path)));
await writeFile(profile, profileText);
function invoke(entry: string, cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd, env: { ...env, JR_INVOKED_AS: "global-jr" }, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 120_000,
  });
}
async function assertNoLinks() {
  assert.deepEqual(await readdir(bin).catch((error: unknown) => {
    if (object(error) && error.code === "ENOENT") return [];
    throw error;
  }), []);
}
const built = join(dist, "just-run.min.mjs");
const feed = join(base, "feed");
invoke(built, resolve(import.meta.dirname, "../.."), "publish", dist, feed);
const installed: unknown = JSON.parse(invoke(built, tool, "install", join(feed, "jr.yaml")));
assert(object(installed) && Array.isArray(installed.manifests) && typeof installed.manifests[0] === "string");
await assertNoLinks();
assert.equal(await readFile(profile, "utf8"), profileText);
const installRoot = dirname(installed.manifests[0]);
const cli = join(installRoot, "just-run.min.mjs");
const builderFile = join(installRoot, "plugins/build/jr.yaml");
const managerFile = join(installRoot, "plugins/just-run/project/jr.yaml");
const builderManifest = await readDocument(builderFile);
const managerManifest = await readDocument(managerFile);
const installedManifest = await readDocument(installed.manifests[0]);
assert(object(builderManifest) && object(managerManifest) && object(installedManifest));
assert.equal(builderManifest.version, installedManifest.version);
assert.equal(managerManifest.version, installedManifest.version);
const sharedFile = join(installRoot, "plugins/tool-actions.mjs");
console.log("随版共享动作模块字节数：", (await readFile(sharedFile)).length, "；JR 入口字节数：", (await readFile(cli)).length);
const time = await readDocument(resolve(import.meta.dirname, "../../plugins/time/jr.yaml"));
assert(object(time) && object(time.exports) && object(time.exports.actions) && object(time.exports.actions.after));
const { description } = time.exports.actions.after;
assert(typeof description === "string" && description.trim());
await rename(feed, join(base, "offline-feed"));
// 此后命令和动作均来自安装目录。
const declarations = join(installRoot, "plugins/declarations/jr.yaml");
await writeFile(join(tool, "jr.yaml"), JSON.stringify({ plugins: {
  make: builderFile,
  manage: managerFile,
  query: declarations,
  clock: join(installRoot, "plugins/time/jr.yaml"),
  python: join(installRoot, "clients/python/jr.yaml"),
  rust: join(installRoot, "clients/rust/jr.yaml"),
}, exports: { actions: { pipeline: { module: "./pipeline.mjs", callbacks: { "/build": {}, "/add": {}, "/list": {} } } } } }));
await writeFile(join(tool, "pipeline.mjs"), `import { appendFile } from "node:fs/promises";
export default async (input, ctx) => {
  await appendFile(input.log, "build; ");
  const built = await ctx.call(input.build, { target: "pack", directory: input.author, out: input.archive });
  await appendFile(input.log, "add; ");
  const added = await ctx.call(input.add, { in: input.consumer, target: built.path });
  await appendFile(input.log, "list; ");
  const entries = await ctx.call(input.list, { in: input.consumer });
  return { built, added, entries };
};`);
await writeFile(join(author, "package.json"), JSON.stringify({
  name: "jr-sample-action", version: "1.0.0", type: "module",
  files: ["jr.yaml", "action.mjs", "command.mjs", "tree.mjs", "helper.mjs"],
}));
await writeFile(join(author, "jr.yaml"), JSON.stringify({
  name: "sample", version: "1.0.0", description: "测试独立命令和动作",
  exports: {
    actions: { hello: "./action.mjs" },
    cli: {
      "sample-command": "./command.mjs",
      tree: { commands: { "read <value>": { call: "./tree.mjs" } } },
    },
  },
}));
await writeFile(join(author, "helper.mjs"), 'export const message = value => "tree:" + value;\n');
await writeFile(join(author, "tree.mjs"), 'export default async ({value}) => (await import("./helper.mjs")).message(value);\n');
await writeFile(join(author, "command.mjs"), 'console.log("linked-ok");\n');
await writeFile(join(author, "action.mjs"), 'export default value => "installed:" + value;\n');
await writeFile(join(consumer, "package.json"), JSON.stringify({ name: "consumer", version: "1.0.0", private: true }));
await writeFile(join(consumer, "jr.yaml"), "exports: {cli: {inspect: jr-sample-action#cli/tree}}\n");
async function action(name: string, input: unknown, entry = cli) {
  const request = join(tool, "request.json");
  await writeFile(request, JSON.stringify({ run: { ["$" + name]: input } }));
  const rows: unknown = JSON.parse(invoke(entry, tool, "run", request));
  assert(Array.isArray(rows) && rows.length === 1 && object(rows[0]));
  return rows[0].result;
}
const clock = { in: tool, from: "clock", kind: "action" };
assert.partialDeepStrictEqual(await action("manage.show", clock), [{ name: "after", description }]);
const sample = { at: 1000, delay: 5000 };
assert.partialDeepStrictEqual(await action("manage.show", { ...clock, name: "after" }), {
  name: "clock.after", description, examples: [sample],
});
assert.deepEqual(await action("clock.after", sample), { nextAt: 6000 });
for (const { language, manifest: name, files } of clientPackages) {
  const directory = join(installRoot, "clients", language);
  const manifest = join(directory, name);
  assert.deepEqual(await action(language + ".locate", {}), { directory, manifest });
  for (const file of [name, ...files]) await access(join(directory, file));
}
const self = await action("query.describe", { file: declarations });
const references = await action("query.references", { file: join(author, "jr.yaml") });
assert.partialDeepStrictEqual(references, [{ field: "/exports/actions/hello", path: join(author, "action.mjs") }]);
const tree = join(author, "tree.mjs");
assert.partialDeepStrictEqual(await action("make.imports", { root: author, files: [tree] }), {
  imports: [{ from: tree, spec: "./helper.mjs", to: join(author, "helper.mjs") }], unknown: [],
});
assert.partialDeepStrictEqual(self, { name: "declarations", version: installedManifest.version,
  documentation: { status: "available", entry: join(dirname(declarations), "README.md") } });
assert(object(self) && object(self.documentation) && typeof self.documentation.entry === "string");
await access(self.documentation.entry);
const providers = [
  declarations, builderFile, managerFile, join(installRoot, "plugins/just-run/service/jr.yaml"),
  join(installRoot, "plugins/events/jr.yaml"), join(installRoot, "plugins/time/jr.yaml"),
];
assert.deepEqual(await action("query.documentation", { files: [...providers, join(author, "jr.yaml")] }), [
  ...providers.map(file => ({ status: "available", entry: join(dirname(file), "README.md") })),
  { status: "unavailable" },
]);
assert.partialDeepStrictEqual(await action("query.entry", { file: declarations, name: "describe" }),
  { name: "describe", kind: "action", readOnly: true });
const info = await action("manage.show", { in: tool, from: "make", name: "build", kind: "action" });
assert.partialDeepStrictEqual(info, {
  alias: "make", kind: "action", name: "make.build", provider: "jr-builder", version: installedManifest.version,
});
assert(object(info) && typeof info.description === "string" && info.description.trim());
const cliInfo: unknown = JSON.parse(invoke(cli, tool, "show", "build", "--from", "make", "--kind", "action", "--in", "."));
assert.deepEqual(cliInfo, info);
const provider = await action("manage.deps", { in: tool, alias: "make" });
assert(object(provider) && provider.directory === dirname(builderFile));
const manager = await action("manage.deps", { in: tool, alias: "manage" });
assert(object(manager) && manager.directory === dirname(managerFile));
assert(typeof manager.description === "string" && manager.description.trim());
assert.partialDeepStrictEqual(manager.entries, [{ name: "switchSource", kind: "action" }]);
// 只用安装版示例、动作与 CLI 查询。同一候选的点查仍须落在这份安装目录。
const examples = join(dirname(managerFile), "examples");
const found: unknown = JSON.parse(invoke(cli, examples, "search", "--in", ".", "--kind", "action", "--match", '{"examples":true}'));
assert(Array.isArray(found) && found.length === 1);
assert.partialDeepStrictEqual(found[0], { alias: "manage", name: "show", status: "match", file: managerFile });
assert.deepEqual(JSON.parse(invoke(cli, examples, "run", "search.yaml")), [{ id: "default", result: found }]);
assert.partialDeepStrictEqual(await action("manage.show", found[0].show), { name: "manage.show", readOnly: true });
await access(join(dirname(managerFile), "docs/search.md"));
// 只带走单文件和匹配插件，按随版示例调用，不复制 Manager 的共享动作模块。
const caller = join(base, "caller.mjs");
await copyFile(cli, caller);
const capabilities = join(base, "capabilities");
await cp(join(installRoot, "plugins/capabilities"), capabilities, { recursive: true });
assert((await readFile(join(capabilities, "README.md"), "utf8")).trim());
const match: unknown = JSON.parse(invoke(caller, base, "show", "match", "--in", capabilities, "--kind", "action"));
assert.partialDeepStrictEqual(match, { provider: "jr-capabilities", version: installedManifest.version, readOnly: true });
assert(object(match) && Array.isArray(match.examples) && match.examples.length);
await writeFile(join(base, "match.json"), JSON.stringify({ run: { $match: match.examples[0] } }));
assert.partialDeepStrictEqual(JSON.parse(invoke(caller, base, "run", "--in", capabilities, "match.json")), [{
  result: { status: "miss", groups: [
    { name: "large", conditions: [{ field: "images", requested: 12, status: "miss" }] },
    { name: "small", conditions: [{ field: "resolution", requested: "4k", status: "miss" }] },
  ] },
}]);
const archive = join(base, "sample.tgz");
const log = join(base, "calls");
const callbacks = { build: { "$make.build": {} }, add: { "$manage.add": {} }, list: { "$manage.show": {} } };
const pipelineInput = { ...callbacks, author, consumer, archive, log };
await writeFile(log, "");
const result = await action("pipeline", pipelineInput);
assert(object(result) && object(result.built) && result.built.target === "pack" && result.built.path === archive);
assert.partialDeepStrictEqual(result.added, { file: join(consumer, "jr.yaml") });
assert(Array.isArray(result.entries) && result.entries.length === 1);
assert.partialDeepStrictEqual(result.entries, [{ name: "inspect", kind: "cli" }]);
assert.partialDeepStrictEqual(await action("manage.show", { in: consumer, from: "jr-sample-action", name: "hello" }),
  { name: "jr-sample-action.hello", kind: "action" });
assert.equal(await readFile(log, "utf8"), "build; add; list; ");
const failed = join(tool, "failed.json");
async function failure(input: typeof pipelineInput, stderr: RegExp, calls: string) {
  await writeFile(log, "");
  await writeFile(failed, JSON.stringify({ run: { $pipeline: input } }));
  assert.throws(() => invoke(cli, tool, "run", failed), { status: 1, stdout: "", stderr });
  assert.equal(await readFile(log, "utf8"), calls);
}
// 已有文件触发相同的制包拒绝；只允许父动作走到 build。
const packError = /sample\.tgz[^\r\n]*插件包已存在/;
await failure(pipelineInput, packError, "build; ");
assert.throws(() => invoke(cli, author, "pack", archive), { status: 1, stdout: "", stderr: packError });
// 第二份包确实已生成。同一个包、同一个不存在的使用方由两条入口拒绝。
const missingConsumer = join(base, "missing-consumer");
const otherArchive = join(base, "other.tgz");
const addError = /--in 找不到清单：[^\r\n]*missing-consumer[\\/]jr\.yaml/;
await failure({ ...pipelineInput, consumer: missingConsumer, archive: otherArchive }, addError, "build; add; ");
await access(otherArchive);
assert.throws(() => invoke(cli, tool, "add", otherArchive, "--in", missingConsumer),
  { status: 1, stdout: "", stderr: addError });
// 即使全局有同名实现，未绑定的消费项目也不能借用。
const decoy = join(base, "make");
await mkdir(decoy);
await writeFile(join(decoy, "jr.yaml"), JSON.stringify({ name: "make", exports: { actions: { build: "./wrong.mjs" } } }));
await writeFile(join(decoy, "wrong.mjs"), 'export default () => "wrong-global";\n');
await action("manage.add", { global: true, target: decoy });
const globalEntry = await action("manage.show", { global: true, from: "make", name: "build", kind: "action" });
assert(object(globalEntry) && globalEntry.kind === "action");
await writeFile(join(consumer, "unbound.json"), JSON.stringify({ run: { "$make.build": { directory: author } } }));
assert.throws(() => invoke(cli, consumer, "run", "unbound.json"), { status: 1, stderr: /make\.build/ });
const standalone = join(base, "standalone");
const compiled = await action("make.build", { target: "build", directory: author, out: standalone });
assert(object(compiled) && compiled.target === "build" && compiled.path === standalone);
const localFeed = join(base, "sample-feed");
const version = await action("make.version", { directory: author, sameVersion: ["package.json"] });
assert.partialDeepStrictEqual(version, { version: "1.0.0" });
const published = await action("make.publish", { directory: author, dir: standalone, feed: localFeed });
assert.partialDeepStrictEqual(published, { name: "sample", version: "1.0.0", manifest: join(localFeed, "jr.yaml") });
const attachments = { dir: localFeed, files: ["jr.yaml"] };
const sha256 = hash("sha256", await readFile(join(localFeed, "jr.yaml")));
const sums = join(localFeed, "SHA256SUMS.txt");
assert.partialDeepStrictEqual(await action("make.checksums", attachments), { path: sums, digests: { "jr.yaml": sha256 } });
assert.equal(await readFile(sums, "utf8"), sha256 + "  jr.yaml\n");
await action("make.checksums", { ...attachments, verify: true });
assert.equal(invoke(join(localFeed, "1.0.0", "tree.mjs"), base, "read", "feed").trim(), "tree:feed");
// 用随版管理动作准备并预览同版异源，再由安装版 CLI 消费该确认值。
const mirror = join(base, "sample-mirror");
await cp(localFeed, mirror, { recursive: true });
const binding = { global: true, alias: "sample" };
const original = join(localFeed, "jr.yaml");
const target = join(mirror, "jr.yaml");
await action("manage.use", { global: true, target: original });
const prepared = await action("manage.switchSource", { ...binding, prepare: target });
assert(object(prepared) && typeof prepared.candidate === "string");
const review = await action("manage.switchSource", { ...binding, candidate: prepared.candidate });
assert(object(review) && typeof review.token === "string");
assert.partialDeepStrictEqual(review, { applied: false, before: { source: original }, after: { source: target } });
invoke(cli, tool, "switch-source", binding.alias, "--candidate", prepared.candidate, "--confirm", review.token);
assert.partialDeepStrictEqual(await action("manage.deps", binding), { source: target, directory: dirname(prepared.candidate) });
await action("manage.remove", { global: true, target: binding.alias });
// 单文件入口能构建，不代表随版动作也能加载离线打包器。用返回的路径直接安装。
const offline = join(base, "offline.install.mjs");
const bundled = await action("make.build", { target: "bundle", jr: dist, out: offline });
assert(object(bundled) && bundled.target === "bundle" && bundled.path === offline);
const receiver = join(base, "receiver");
execFileSync(process.execPath, [bundled.path, "--dir", receiver], {
  cwd: base, env: { ...env, PATH: "" }, stdio: "pipe", windowsHide: true, timeout: 45_000,
});
const received = join(receiver, "just-run.min.mjs");
assert.partialDeepStrictEqual(JSON.parse(invoke(received, base, "check")), { ok: true, readme: join(receiver, "README.md") });
const windows = process.platform === "win32";
const linked = join(bin, windows ? "sample-command.cmd" : "sample-command");
await action("manage.add", { global: true, target: archive });
await assertNoLinks();
// 链接必须使用提供方的安装入口，不能依赖发起请求的单文件或项目。
const link = await action("manage.link", { target: "sample-command" }, caller);
assert.partialDeepStrictEqual(link, { file: linked, names: ["sample-command"] });
await rename(caller, join(base, "offline-caller.mjs"));
await rename(tool, join(base, "offline-tool"));
const launched = execFileSync(windows ? process.env.ComSpec! : linked, windows ? ["/d", "/c", "sample-command.cmd"] : [],
  { cwd: dirname(linked), env, encoding: "utf8", windowsHide: true, timeout: 45_000 });
assert.equal(launched.trim(), "linked-ok");
// 解除由另一个显式绑定的工具项目发起，而非已移走的请求项目。
await mkdir(tool);
await writeFile(join(tool, "jr.yaml"), JSON.stringify({ plugins: { manage: managerFile } }));
await action("manage.unlink", { target: "sample-command" });
await assert.rejects(access(linked), { code: "ENOENT" });
await rename(author, join(base, "offline-author"));
assert.equal(execFileSync(process.execPath, [join(standalone, "tree.mjs"), "read", "ok"], { cwd: base, env, encoding: "utf8" }).trim(), "tree:ok");
await rename(archive, join(base, "offline-sample.tgz"));
assert.deepEqual(JSON.parse(invoke(cli, consumer, "run", "jr-sample-action.hello", "ok")), [{ id: "default", result: "installed:ok" }]);
assert.equal(await readFile(profile, "utf8"), profileText);
const preview = await action("manage.setup", { profile });
assert(object(preview) && preview.mode === "preview" && preview.profile === profile);
assert.equal(await readFile(profile, "utf8"), profileText);

console.log("安装版工具动作：父动作串接及失败停止、未绑定拒绝、离线独立入口、链接与 profile 预览通过");
