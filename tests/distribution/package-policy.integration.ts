// node tests/distribution/package-policy.integration.ts：只用合成包和隔离目录。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtempDisposable, readdir, readFile, realpath, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { artifact as buildArtifact } from "@just-run/build/artifact";
import { parse } from "yaml";
import { packPlugin, type PackOptions } from "@just-run/build/package";
import { readAll } from "@just-run/declarations/manifest";
import { runPnpm } from "../../plugins/pnpm/pnpm.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-pack-policy-"));
const at = (...parts: string[]) => join(lab.path, ...parts);
// 制包在当前进程调用，消费在子进程调用。两边都不读用户的 pnpm 配置和 JR 绑定。
const previous = process.env;
using cleanup = new DisposableStack();
cleanup.defer(() => { process.env = previous; });
process.env = {
  PATH: previous.PATH, SystemRoot: previous.SystemRoot, HOME: lab.path, USERPROFILE: lab.path, JR_HOME: at("home"),
  TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  pnpm_config_offline: "true", pnpm_config_store_dir: at("store"), pnpm_config_cache_dir: at("cache"),
};
function invokeAs(entry: "jr" | "global-jr", cwd: string, ...args: string[]) {
  const run = spawnSync(process.execPath, ["--no-global-search-paths", cli, ...args], {
    cwd, encoding: "utf8", timeout: 30_000, env: { ...process.env, JR_INVOKED_AS: entry },
  });
  assert.ifError(run.error);
  assert.equal(run.signal, null);
  return run;
}
const invoke = (cwd: string, ...args: string[]) => invokeAs("jr", cwd, ...args);
async function runFirst(cwd: string, expected: string | number) {
  await writeFile(join(cwd, "verify.yaml"), "run: {$first: {}}");
  const run = invokeAs("global-jr", cwd, "run", "verify.yaml");
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [{ id: "default", result: expected }]);
}
const writeJson = (file: string, value: unknown) => writeFile(file, JSON.stringify(value));
async function pack(project: string, file: string, options?: PackOptions) {
  const result = await buildArtifact({ target: "pack", directory: project, out: file, ...options });
  assert.equal(result.target, "pack");
  return result;
}
async function unpackPlugin(file: string, dest: string) {
  await mkdir(dest, { recursive: true });
  execFileSync("tar", ["-xzf", file, "-C", dest], { timeout: 15_000, windowsHide: true });
  return join(dest, "package");
}
async function rejectsWithoutPackage(project: string, file: string, error: RegExp, options?: PackOptions) {
  await assert.rejects(pack(project, file, options), error);
  await assert.rejects(lstat(file), { code: "ENOENT" });
}
async function writeLibrary(dir: string, name: string, value: string, version = "1.0.0") {
  await mkdir(dir, { recursive: true });
  await writeJson(join(dir, "package.json"), { name, version, type: "module", main: "index.js" });
  await writeFile(join(dir, "index.js"), `export default ${JSON.stringify(value)};`);
}
const author = at("author");
const installed = join(author, "node_modules");
const inlineSource = at("installed", "inline-lib");
const linkType = process.platform === "win32" ? "junction" : "dir";
await writeLibrary(inlineSource, "inline-lib", "inside");
await writeLibrary(join(installed, "external-lib"), "external-lib", "author");
await symlink(inlineSource, join(installed, "inline-lib"), linkType);
const authorPackage = { name: "fixture-policy", version: "1.0.0", type: "module",
  files: ["jr.yaml", "act.js"], dependencies: { "inline-lib": "1.0.0", "external-lib": "1.0.0" } };
await writeJson(join(author, "package.json"), authorPackage);
const policy = { name: "fixture-policy", exports: {
  cli: { tool: { commands: { run: "$first" } } },
  actions: { first: "./act.js#first", second: "./act.js#second" },
} };
await writeJson(join(author, "resources.json"), { "assets/guide.txt": { content: "guide" } });
const withResources = { ...policy, resources: "./resources.json" };
await writeJson(join(author, "jr.yaml"), withResources);
const code = 'import a from "inline-lib"; import b from "external-lib"; export const first = () => a + ":" + b; export const second = () => "second";';
await writeFile(join(author, "act.js"), code);
const artifact = at("plugin.tgz");
const result = await pack(author, artifact, {
  packages: { "inline-lib": "inline", "external-lib": "external" }, entries: { actions: ["first"] },
});
assert.equal(result.file, artifact);
assert.deepEqual(result.entries, { cli: [], actions: ["first"] });
assert.deepEqual(result.dependencies, { "external-lib": "external", "inline-lib": "inline" });
assert.deepEqual(JSON.parse(await readFile(join(author, "package.json"), "utf8")), authorPackage);
assert.deepEqual(JSON.parse(await readFile(join(author, "jr.yaml"), "utf8")), withResources);
await assert.rejects(lstat(join(author, "fixture-policy-1.0.0.tgz")), { code: "ENOENT" });
const root = await unpackPlugin(artifact, at("unpack"));
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
assert.equal(pkg.dependencies["inline-lib"], undefined);
assert.equal(pkg.dependencies["external-lib"], "1.0.0");
const definition = await readAll(join(root, "jr.yaml"));
assert.deepEqual(Object.keys(definition.actions), ["first"]);
assert.deepEqual(Object.keys(definition.cli), []);
assert.deepEqual(definition.doc.resources, ["assets/guide.txt"]);
assert.equal(await readFile(join(root, "assets/guide.txt"), "utf8"), "guide");
assert.equal(await readFile(join(root, "act.js"), "utf8"), code);
await assert.rejects(lstat(join(root, "resources.json")), { code: "ENOENT" });
// 在写入消费方依赖和请求前原样复包。只比交付文件，不要求 tar 元数据或压缩方式相同。
const repacked = at("repacked.tgz");
const occupied = at("occupied.tgz");
await writeFile(occupied, "existing");
await assert.rejects(runPnpm(root, ["pack", "--out", occupied]), /已存在/);
assert.equal(await readFile(occupied, "utf8"), "existing");
await runPnpm(root, ["pack", "--out", repacked]);
const second = await unpackPlugin(repacked, at("repacked"));
async function members(dir: string) {
  const items = await readdir(dir, { recursive: true, withFileTypes: true });
  return items.filter(item => item.isFile()).map(item => relative(dir, join(item.parentPath, item.name))).sort();
}
const files = await members(root);
assert.deepEqual(await members(second), files, "pnpm 再制包不能漏掉生成的模块或资源");
for (const path of files) {
  const actual = await readFile(join(second, path));
  if (path === "package.json") assert.deepEqual(JSON.parse(actual.toString()), pkg);
  else assert(actual.equals(await readFile(join(root, path))), "再制包内容变化：" + path);
}
await writeJson(join(author, "jr.yaml"), policy);
const cliArchive = at("cli.tgz");
const onlyCli = await pack(author, cliArchive, { entries: { cli: ["tool"] } });
assert.deepEqual(onlyCli.entries, { cli: ["tool"], actions: [] });
const cliRoot = await unpackPlugin(cliArchive, at("cli-unpack"));
const cliDefinition = await readAll(join(cliRoot, "jr.yaml"));
assert.deepEqual(Object.keys(cliDefinition.actions), []);
await writeLibrary(join(installed, "undeclared-lib"), "undeclared-lib", "wrong");
await writeFile(join(author, "act.js"), 'import a from "inline-lib"; import b from "undeclared-lib"; export const first = () => a + b; export const second = () => "second";');
const inlineLibrary = { packages: { "inline-lib": "inline" } } satisfies PackOptions;
await rejectsWithoutPackage(author, at("undeclared.tgz"), /声明运行依赖 undeclared-lib/, inlineLibrary);
await writeFile(join(author, "act.js"), 'import a from "inline-lib"; import b from "./node_modules/external-lib/index.js"; export const first = () => a + b; export const second = () => "second";');
await rejectsWithoutPackage(author, at("relative-dependency.tgz"), /external-lib.*请用包名导入/, inlineLibrary);
await mkdir(join(author, "lib"));
await writeFile(join(author, "lib", "impl.js"), 'export default new URL("./data.txt", import.meta.url).href;');
const withLib = { ...authorPackage, files: [...authorPackage.files, "lib"] };
await writeJson(join(author, "package.json"), withLib);
await writeFile(join(author, "act.js"), 'import a from "inline-lib"; import b from "./lib/impl.js"; export const first = () => a + b; export const second = () => "second";');
await rejectsWithoutPackage(author, at("moved.tgz"), /impl\.js.*import\.meta/, inlineLibrary);
// 外置包名相同，不代表内联依赖所引用的实例可以改由消费方解析。
await writeLibrary(join(inlineSource, "node_modules", "external-lib"), "external-lib", "nested", "2.0.0");
await writeJson(join(inlineSource, "package.json"), { name: "inline-lib", version: "1.0.0", type: "module", main: "index.js",
  dependencies: { "external-lib": "2.0.0" } });
await writeFile(join(inlineSource, "index.js"), 'export { default } from "external-lib";');
await writeFile(join(author, "act.js"), code);
await rejectsWithoutPackage(author, at("wrong-external-instance.tgz"), /inline-lib.*无法保留外置依赖 external-lib/,
  { packages: { "inline-lib": "inline", "external-lib": "external" }, entries: { actions: ["first"] } });
await writeLibrary(inlineSource, "inline-lib", "inside");
// 只有内联才触发转换；原本能直接运行的 CJS 不应固化打包暂存目录。
await writeJson(join(author, "package.json"), { ...withLib, files: ["jr.yaml", "act.cjs", "data.cjs"] });
await writeJson(join(author, "jr.yaml"), { exports: { actions: { first: "./act.cjs" } } });
await writeFile(join(author, "act.cjs"), 'const a = require("inline-lib"); module.exports = () => [a, require.resolve("./data.cjs")];');
await writeFile(join(author, "data.cjs"), "module.exports = 1;");
await rejectsWithoutPackage(author, at("resolved-temp-path.tgz"), /合并后无法保留 require\.resolve/,
  inlineLibrary);
await writeJson(join(author, "package.json"), { ...withLib, files: ["jr.yaml", "act.cts"] });
await writeJson(join(author, "jr.yaml"), { exports: { actions: { first: "./act.cts" } } });
await writeFile(join(author, "act.cts"), 'module.exports = (): string => require.resolve("external-lib");');
const resolveArchive = at("external-resolve.tgz");
await pack(author, resolveArchive);
const resolveRoot = await unpackPlugin(resolveArchive, at("unpacked-resolve"));
for (const consumer of [root, cliRoot, resolveRoot]) {
  await writeLibrary(join(consumer, "node_modules", "external-lib"), "external-lib", "consumer");
}
await writeLibrary(join(cliRoot, "node_modules", "inline-lib"), "inline-lib", "external");
await rename(author, at("retired"));
await rename(inlineSource, at("retired-inline-source"));
await runFirst(root, "inside:consumer");
const command = invoke(cliRoot, "tool", "run");
assert.equal(command.status, 0, command.stderr);
assert.equal(command.stdout.trim(), "external:consumer");
await runFirst(resolveRoot, await realpath(join(resolveRoot, "node_modules", "external-lib", "index.js")));

// 成员移出工作区再制包时，仍须保留 pnpm 在原工作区解析的依赖和根许可证。
const workspace = at("workspace"), member = join(workspace, "plugin");
await mkdir(member, { recursive: true });
await writeJson(join(workspace, "package.json"), { private: true });
await writeFile(join(workspace, "pnpm-workspace.yaml"), "packages: [plugin]\noffline: true\ncatalog: {fixture-lib: ^2.3.4}\n");
await writeFile(join(workspace, "LICENSE"), "workspace license");
await writeJson(join(member, "package.json"), { name: "fixture-member", version: "1.0.0",
  files: ["jr.yaml", "first.ts"], dependencies: { "fixture-lib": "catalog:" } });
await writeJson(join(member, "jr.yaml"), { exports: { actions: { first: "./first.ts" } } });
await writeFile(join(member, "first.ts"), "export default (): number => 42;");
await pack(member, at("jr-member.tgz"));
await rename(workspace, at("retired-workspace"));
const delivered = await unpackPlugin(at("jr-member.tgz"), at("jr-member"));
assert.partialDeepStrictEqual(JSON.parse(await readFile(join(delivered, "package.json"), "utf8")), {
  name: "fixture-member", version: "1.0.0",
  dependencies: { "fixture-lib": "^2.3.4" },
});
assert.equal(await readFile(join(delivered, "LICENSE"), "utf8"), "workspace license");
const first = (await readAll(join(delivered, "jr.yaml"))).actions.first;
assert(typeof first === "string" && /\.[cm]?js$/.test(first));
await runFirst(delivered, 42);

const override = at("override");
await mkdir(override);
const library = { name: "fixture-override", version: "1.0.0", type: "module", exports: { ".": "./a.ts" } };
await writeJson(join(override, "package.json"), library);
await writeFile(join(override, "a.ts"), 'export const source = "author";');
// 直接制包纯模块时没有 JR 清单参与版本校验，仍须在确定输出路径前拒绝版本范围。
await assert.rejects(packPlugin(override, [], { version: "^1.0.0" }), /version.*精确版本/);
await assert.rejects(lstat(join(override, "dist")), { code: "ENOENT" });
// pnpm 改写的是同一导出名。不能按作者的 "." 编译 a.ts，再当成 b.ts 发布。
await writeFile(join(override, "b.ts"), 'export const source = "published";');
await writeJson(join(override, "package.json"), { ...library, publishConfig: { exports: { ".": "./b.ts" } } });
await rejectsWithoutPackage(override, at("override.tgz"), /publishConfig.*TypeScript.*入口.*\./);

// 可选引用未安装时仍保留原声明；非可选引用继续严格失败。
const optional = at("optional");
await mkdir(optional);
await writeFile(join(optional, "package.json"), JSON.stringify({ name: "fixture-optional", version: "1.0.0", type: "module",
  optionalDependencies: { "fixture-missing": "1.0.0" } }));
const optionalDoc = { name: "fixture-optional", plugins: { extra: { package: "fixture-missing", optional: true } },
  exports: { actions: { first: "./act.js#first" } } };
await writeFile(join(optional, "jr.yaml"), JSON.stringify(optionalDoc));
await writeFile(join(optional, "act.js"), 'export const first = () => "ok";');
const optionalFile = at("optional.tgz");
await pack(optional, optionalFile);
const optionalRoot = await unpackPlugin(optionalFile, at("optional-unpack"));
const optionalManifest = await readAll(join(optionalRoot, "jr.yaml"));
assert.deepEqual(optionalManifest.refs.extra, { package: "fixture-missing", optional: true });
await writeFile(join(optional, "jr.yaml"), JSON.stringify({ ...optionalDoc, plugins: { extra: { package: "fixture-missing" } } }));
await rejectsWithoutPackage(optional, at("required.tgz"), /fixture-missing.*未安装/);

// 选中的固定请求通过回调引用两个内部动作；无关动作和依赖均缺件。
const partial = at("partial");
await mkdir(partial);
await writeFile(join(partial, "package.json"), JSON.stringify({ name: "fixture-partial", version: "1.0.0", type: "module",
  dependencies: { "fixture-unused": "1.0.0" } }));
await writeFile(join(partial, "jr.yaml"), `name: fixture-partial
plugins:
  unused: {package: fixture-unused}
exports:
  cli:
    tool run: ./flow.yaml
  actions:
    worker:
      module: ./worker.mjs
      callbacks: {/via: {}}
    finish: ./finish.mjs
    unrelated: ./missing.mjs
`);
await writeFile(join(partial, "flow.yaml"), 'run: {$worker: {via: {$finish: {}}}}\n');
await writeFile(join(partial, "worker.mjs"), 'export default async (input, ctx) => ctx.call(input.via, "payload");');
await writeFile(join(partial, "finish.mjs"), 'export default input => "done:" + input;');
const partialFile = at("partial.tgz");
const requested = { entries: { cli: ["tool"] } };
await pack(partial, partialFile, requested);
const partialRoot = await unpackPlugin(partialFile, at("partial-unpack"));
const partialRun = invoke(partialRoot, "tool", "run");
assert.equal(partialRun.status, 0, partialRun.stderr);
assert.equal(partialRun.stdout.trim(), "done:payload");
await rename(join(partial, "finish.mjs"), join(partial, "not-packed.txt"));
await rejectsWithoutPackage(partial, at("partial-broken.tgz"), /缺少.*finish\.mjs/, requested);
await rename(join(partial, "not-packed.txt"), join(partial, "finish.mjs"));
await writeFile(join(partial, "flow.yaml"), 'run: {$unused.action: {}}\n');
await rejectsWithoutPackage(partial, at("partial-dependency.tgz"), /fixture-unused.*未安装/, requested);

// 同一压缩包可被两个项目挂载；缺席只在实际请求回调时失败，不能当成直接调用。
const callback = at("callback");
await mkdir(callback);
await writeJson(join(callback, "package.json"), { name: "fixture-callback", version: "1.0.0", type: "module",
  optionalDependencies: { "fixture-refresh": "1.0.0" } });
const callbackDoc = {
  name: "fixture-callback", plugins: { refresh: { package: "fixture-refresh", optional: true }, builder: { module: "./author-dev.yaml", dev: true } },
  commands: { "author-only": "./author.yaml" },
  exports: {
    cli: { tool: { commands: { cached: "./cached.yaml", fresh: "./fresh.yaml" } } },
    actions: { worker: { module: "./worker.mjs", callbacks: { "/via": {} }, slots: ["/ordinary"] } },
  },
};
// 顶层引用展开后出现的作者字段也不能留在交付清单。
await writeJson(join(callback, "jr.yaml"), { $ref: "#/defs/project", defs: { project: callbackDoc } });
await writeFile(join(callback, "worker.mjs"), 'export default (input, ctx) => input.fresh ? ctx.call(input.via, "now") : "cached";');
await writeFile(join(callback, "cached.yaml"), 'run: {$worker: {via: {$refresh.go: {}}}}');
await writeFile(join(callback, "fresh.yaml"), 'run: {$worker: {fresh: true, via: {$refresh.go: {}}}}');
const callbackFile = at("callback.tgz"), defaultCallbackFile = at("default-callback.tgz");
await pack(callback, defaultCallbackFile);
const defaultCallback = await unpackPlugin(defaultCallbackFile, at("unpacked-default-callback"));
assert.deepEqual(parse(await readFile(join(defaultCallback, "jr.yaml"), "utf8")).plugins.refresh,
  { package: "fixture-refresh", optional: true });
await pack(callback, callbackFile, requested);
await writeFile(join(callback, "fresh.yaml"), 'run: {$refresh.go: {}}');
await rejectsWithoutPackage(callback, at("optional-direct.tgz"), /refresh.go.*未安装/);
await writeFile(join(callback, "fresh.yaml"), 'run: {$worker: {ordinary: {$refresh.go: {}}, via: {$refresh.go: {}}}}');
await rejectsWithoutPackage(callback, at("optional-slot.tgz"), /refresh.go.*未安装/, requested);
await rename(callback, at("retired-callback"));
for (const installed of [false, true]) {
  const consumer = at("consumer-" + installed);
  const modules = join(consumer, "node_modules");
  const staged = await unpackPlugin(callbackFile, modules);
  const provider = join(modules, "fixture-callback");
  await rename(staged, provider);
  const manifest = parse(await readFile(join(provider, "jr.yaml"), "utf8"));
  assert.equal(manifest.commands, undefined);
  assert.equal(manifest.plugins.builder, undefined);
  assert.deepEqual(manifest.plugins.refresh, { package: "fixture-refresh", optional: true });
  await writeJson(join(consumer, "package.json"), { dependencies: { "fixture-callback": "1.0.0" } });
  await writeJson(join(consumer, "jr.yaml"), { plugins: { provider: { package: "fixture-callback" } },
    exports: { cli: { buyer: "provider#cli/tool" } } });
  if (installed) {
    const refresh = join(provider, "node_modules", "fixture-refresh");
    await mkdir(refresh, { recursive: true });
    await writeJson(join(refresh, "package.json"), { name: "fixture-refresh", version: "1.0.0" });
    await writeJson(join(refresh, "jr.yaml"), { exports: { actions: { go: "./action.mjs" } } });
    await writeFile(join(refresh, "action.mjs"), 'export default input => "fresh:" + input;');
  }
  const cached = invoke(consumer, "buyer", "cached");
  assert.equal(cached.status, 0, cached.stderr);
  assert.equal(cached.stdout.trim(), "cached");
  const fresh = invoke(consumer, "buyer", "fresh");
  if (installed) {
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.equal(fresh.stdout.trim(), "fresh:now");
  } else {
    assert.notEqual(fresh.status, 0);
    assert.match(fresh.stderr, /fixture-refresh.*未安装/);
  }
}

// 相对清单是完整的包内依赖；还要检查父命令额外挂载的、未独立导出的片段。
const mount = at("mount"), child = join(mount, "lib");
await mkdir(child, { recursive: true });
const mountPkg = { name: "fixture-mount", version: "1.0.0",
  files: ["jr.yaml", "lib/jr.yaml", "lib/helper.yaml", "lib/ok.mjs", "lib/bad.mjs", "lib/public.ts"] };
await writeJson(join(mount, "package.json"), mountPkg);
const plugins = { lib: "./lib/jr.yaml", helper: "./lib/helper.yaml" };
await writeJson(join(child, "helper.yaml"), {
  plugins: { work: "./bad.mjs" }, defs: { internal: { call: "$work" } },
});
await writeJson(join(mount, "jr.yaml"), { plugins, exports: { cli: { tool: { call: "$helper.work" } } } });
await rejectsWithoutPackage(mount, at("private-target.tgz"), /未找到.*动作 helper\.work/, requested);
await writeJson(join(mount, "jr.yaml"), { plugins, exports: { cli: {
  tool: { commands: {
    action: "$lib.ok", snippet: "lib#/defs/snippet", converted: "lib#cli/public", internal: "helper#/defs/internal",
  } },
} } });
await writeJson(join(child, "jr.yaml"), {
  commands: { author: "./dev.yaml" }, plugins: { dev: { module: "./dev.mjs", dev: true } },
  defs: { snippet: { call: "./snippet.mjs" } },
  exports: { actions: { ok: "./ok.mjs", bad: "./bad.mjs" }, cli: { public: { call: "./public.ts" } } },
});
await writeFile(join(child, "ok.mjs"), 'export default () => "ok";');
await writeFile(join(child, "snippet.mjs"), 'export default () => "snippet";');
await writeFile(join(child, "public.ts"), 'export default (): string => "converted";');
await rejectsWithoutPackage(mount, at("missing-child-export.tgz"), /插件包缺少 .*lib[/\\]bad.mjs/, requested);
await writeFile(join(child, "bad.mjs"), 'export default () => "other";');
await rejectsWithoutPackage(mount, at("missing-mounted-fragment.tgz"), /插件包缺少 .*lib[/\\]snippet.mjs/, requested);
mountPkg.files.push("lib/snippet.mjs");
await writeJson(join(mount, "package.json"), mountPkg);
const mountFile = at("mount.tgz");
await pack(mount, mountFile, requested);
const mounted = await unpackPlugin(mountFile, at("unpacked-mount"));
await rename(mount, at("retired-mount"));
const childDoc = parse(await readFile(join(mounted, "lib", "jr.yaml"), "utf8"));
assert.equal(childDoc.commands, undefined);
assert.equal(childDoc.plugins?.dev, undefined);
assert.ok(childDoc.exports.actions.bad);
// 在普通临时目录执行成功还可能是 Node 直接加载了 TS。
assert.match(childDoc.exports.cli.public.call, /\.[cm]?js$/);
for (const [command, expected] of [["action", "ok"], ["snippet", "snippet"], ["converted", "converted"], ["internal", "other"]]) {
  const result = invoke(mounted, "tool", command);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), expected);
}
console.log("插件包验证了实际依赖来源、缺席回调、挂载闭包和无作者字段的交付清单。");
