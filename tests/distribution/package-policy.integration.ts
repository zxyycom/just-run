// node tests/distribution/package-policy.integration.ts：只用合成包和隔离目录。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { packPlugin } from "../../plugins/build/package.ts";
import { readProjectDefinition } from "../../src/manifest.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-pack-policy-"));
const at = (...parts: string[]) => join(lab.path, ...parts);
const cli = join(import.meta.dirname, "../../src/cli.ts");
const invoke = (cwd: string, ...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
const writeJson = (file: string, value: unknown) => writeFile(file, JSON.stringify(value));
async function unpackPlugin(file: string, dest: string) {
  await mkdir(dest, { recursive: true });
  execFileSync("tar", ["-xzf", file, "-C", dest]);
  return join(dest, "package");
}
async function rejectsWithoutPackage(project: string, file: string, error: RegExp, options?: Parameters<typeof packPlugin>[2]) {
  await assert.rejects(packPlugin(await readProjectDefinition(join(project, "jr.yaml")), [file], options), error);
  await assert.rejects(lstat(file), { code: "ENOENT" });
}
const author = at("author"), unpack = at("unpack");
await mkdir(join(author, "node_modules", "inline-lib"), { recursive: true });
await mkdir(join(author, "node_modules", "external-lib"), { recursive: true });
await mkdir(unpack);
for (const [name, value] of [["inline-lib", "inside"], ["external-lib", "author"]]) {
  const dir = join(author, "node_modules", name);
  await writeFile(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", type: "module", main: "index.js" }));
  await writeFile(join(dir, "index.js"), `export default ${JSON.stringify(value)};`);
}
await writeFile(join(author, "package.json"), JSON.stringify({ name: "fixture-policy", version: "1.0.0", type: "module",
  files: ["jr.yaml", "act.js"], dependencies: { "inline-lib": "1.0.0", "external-lib": "1.0.0" } }));
await writeFile(join(author, "jr.yaml"), `name: fixture-policy\nexports:\n  cli:\n    tool:\n      commands:\n        run: $first\n  actions:\n    first: ./act.js#first\n    second: ./act.js#second\n`);
const code = 'import a from "inline-lib"; import b from "external-lib"; export const first = () => a + ":" + b; export const second = () => "second";';
await writeFile(join(author, "act.js"), code);
const artifact = at("plugin.tgz");
const result = await packPlugin(await readProjectDefinition(join(author, "jr.yaml")), [artifact], {
  packages: { "inline-lib": "inline", "external-lib": "external" }, entries: { actions: ["first"] },
});
assert.equal(result.file, artifact);
assert.deepEqual(result.entries.cli, []);
assert.deepEqual(result.entries.actions, ["first"]);
assert.deepEqual(result.dependencies, { "external-lib": "external", "inline-lib": "inline" });
execFileSync("tar", ["-xzf", artifact, "-C", unpack]);
const root = join(unpack, "package");
const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
assert.equal(pkg.dependencies["inline-lib"], undefined);
assert.equal(pkg.dependencies["external-lib"], "1.0.0");
const doc = parse(await readFile(join(root, "jr.yaml"), "utf8"));
assert.deepEqual(Object.keys(doc.exports.actions), ["first"]);
assert.deepEqual(Object.keys(doc.exports.cli), []);
const cliArchive = at("cli.tgz");
const onlyCli = await packPlugin(await readProjectDefinition(join(author, "jr.yaml")), [cliArchive], { entries: { cli: ["tool"] } });
assert.deepEqual(onlyCli.entries, { cli: ["tool"], actions: [] });
const cliUnpack = at("cli-unpack");
await mkdir(cliUnpack);
execFileSync("tar", ["-xzf", cliArchive, "-C", cliUnpack]);
const cliDoc = parse(await readFile(join(cliUnpack, "package", "jr.yaml"), "utf8"));
assert.deepEqual(Object.keys(cliDoc.exports.actions), []);
assert.deepEqual(Object.keys(cliDoc.exports.cli), ["tool"]);
assert.equal(cliDoc.plugins.first, "./act.js#first");
await mkdir(join(author, "node_modules", "undeclared-lib"));
await writeFile(join(author, "node_modules", "undeclared-lib", "package.json"), JSON.stringify({ name: "undeclared-lib", version: "1.0.0", type: "module", main: "index.js" }));
await writeFile(join(author, "node_modules", "undeclared-lib", "index.js"), 'export default "wrong";');
await writeFile(join(author, "act.js"), 'import a from "inline-lib"; import b from "undeclared-lib"; export const first = () => a + b; export const second = () => "second";');
await assert.rejects(packPlugin(await readProjectDefinition(join(author, "jr.yaml")), [at("undeclared.tgz")], { packages: { "inline-lib": "inline" } }), /声明运行依赖 undeclared-lib/);
await mkdir(join(author, "lib"));
await writeFile(join(author, "lib", "impl.js"), 'export default new URL("./data.txt", import.meta.url).href;');
const originalPkg = await readFile(join(author, "package.json"), "utf8");
const withLib = JSON.parse(originalPkg);
withLib.files.push("lib");
await writeFile(join(author, "package.json"), JSON.stringify(withLib));
await writeFile(join(author, "act.js"), 'import a from "inline-lib"; import b from "./lib/impl.js"; export const first = () => a + b; export const second = () => "second";');
await assert.rejects(packPlugin(await readProjectDefinition(join(author, "jr.yaml")), [at("moved.tgz")], { packages: { "inline-lib": "inline" } }), /impl\.js.*import\.meta/);
// 外置包名相同，不代表内联依赖所引用的实例可以改由消费方解析。
const nested = join(author, "node_modules", "inline-lib");
await mkdir(join(nested, "node_modules", "external-lib"), { recursive: true });
await writeJson(join(nested, "package.json"), { name: "inline-lib", version: "1.0.0", type: "module", main: "index.js",
  dependencies: { "external-lib": "2.0.0" } });
await writeJson(join(nested, "node_modules", "external-lib", "package.json"), { name: "external-lib", version: "2.0.0", type: "module", main: "index.js" });
await writeFile(join(nested, "node_modules", "external-lib", "index.js"), 'export default "nested";');
await writeFile(join(nested, "index.js"), 'export { default } from "external-lib";');
await writeFile(join(author, "act.js"), code);
await rejectsWithoutPackage(author, at("wrong-external-instance.tgz"), /inline-lib.*无法保留外置依赖 external-lib/,
  { packages: { "inline-lib": "inline", "external-lib": "external" }, entries: { actions: ["first"] } });
await writeFile(join(nested, "index.js"), 'export default "inside";');
// 只有内联才触发转换；原本能直接运行的 CJS 不应固化打包暂存目录。
await writeJson(join(author, "package.json"), { ...withLib, files: ["jr.yaml", "act.cjs", "data.cjs"] });
const authorDoc = await readFile(join(author, "jr.yaml"), "utf8");
await writeJson(join(author, "jr.yaml"), { exports: { actions: { first: "./act.cjs" } } });
await writeFile(join(author, "act.cjs"), 'const a = require("inline-lib"); module.exports = () => [a, require.resolve("./data.cjs")];');
await writeFile(join(author, "data.cjs"), "module.exports = 1;");
await rejectsWithoutPackage(author, at("resolved-temp-path.tgz"), /合并后无法保留 require\.resolve/,
  { packages: { "inline-lib": "inline" } });
await writeFile(join(author, "jr.yaml"), authorDoc);
await writeFile(join(author, "package.json"), originalPkg);
await writeFile(join(author, "act.js"), code);
await mkdir(join(root, "node_modules", "external-lib"), { recursive: true });
await writeFile(join(root, "node_modules", "external-lib", "package.json"), JSON.stringify({ name: "external-lib", type: "module", main: "index.js" }));
await writeFile(join(root, "node_modules", "external-lib", "index.js"), 'export default "consumer";');
await rename(author, at("retired"));
const entry = doc.exports.actions.first.split("#")[0];
const loaded = await import(join(root, entry));
assert.equal(loaded.first(), "inside:consumer");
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
await packPlugin(await readProjectDefinition(join(optional, "jr.yaml")), [optionalFile]);
const optionalUnpack = at("optional-unpack");
await mkdir(optionalUnpack);
execFileSync("tar", ["-xzf", optionalFile, "-C", optionalUnpack]);
const optionalManifest = parse(await readFile(join(optionalUnpack, "package", "jr.yaml"), "utf8"));
assert.deepEqual(optionalManifest.plugins.extra, { package: "fixture-missing", optional: true });
await writeFile(join(optional, "jr.yaml"), JSON.stringify({ ...optionalDoc, plugins: { extra: { package: "fixture-missing" } } }));
await assert.rejects(packPlugin(await readProjectDefinition(join(optional, "jr.yaml")), [at("required.tgz")]), /fixture-missing.*未安装/);

// 选中的固定请求通过回调引用两个内部动作；无关动作和依赖均缺件。
const partial = at("partial"), partialUnpack = at("partial-unpack");
await mkdir(partial);
await mkdir(partialUnpack);
await writeFile(join(partial, "package.json"), JSON.stringify({ name: "fixture-partial", version: "1.0.0", type: "module",
  dependencies: { "fixture-unused": "1.0.0" } }));
await writeFile(join(partial, "jr.yaml"), `name: fixture-partial
plugins:
  unused: {package: fixture-unused}
exports:
  cli:
    tool:
      commands:
        run: ./flow.yaml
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
await packPlugin(await readProjectDefinition(join(partial, "jr.yaml")), [partialFile], { entries: { cli: ["tool"] } });
execFileSync("tar", ["-xzf", partialFile, "-C", partialUnpack]);
const partialRoot = join(partialUnpack, "package");
const partialDoc = parse(await readFile(join(partialRoot, "jr.yaml"), "utf8"));
assert.deepEqual(Object.keys(partialDoc.plugins).sort(), ["finish", "worker"]);
assert.equal(execFileSync(process.execPath, [cli, "tool", "run"],
  { cwd: partialRoot, encoding: "utf8", env: process.env }).trim(), "done:payload");
await rename(join(partial, "finish.mjs"), join(partial, "not-packed.txt"));
await assert.rejects(packPlugin(await readProjectDefinition(join(partial, "jr.yaml")), [at("partial-broken.tgz")],
  { entries: { cli: ["tool"] } }), /缺少.*finish\.mjs/);
await rename(join(partial, "not-packed.txt"), join(partial, "finish.mjs"));
await writeFile(join(partial, "flow.yaml"), 'run: {$unused.action: {}}\n');
await assert.rejects(packPlugin(await readProjectDefinition(join(partial, "jr.yaml")), [at("partial-dependency.tgz")],
  { entries: { cli: ["tool"] } }), /fixture-unused.*未安装/);

// 同一压缩包可被两个项目挂载；缺席只在实际请求回调时失败，不能当成直接调用。
const callback = at("callback");
await mkdir(callback);
await writeJson(join(callback, "package.json"), { name: "fixture-callback", version: "1.0.0", type: "module",
  optionalDependencies: { "fixture-refresh": "1.0.0" } });
const callbackDoc = {
  name: "fixture-callback", plugins: { refresh: { package: "fixture-refresh", optional: true } },
  commands: { "author-only": "./author.yaml" }, devPlugins: { builder: "./author-dev.yaml" },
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
await packPlugin(await readProjectDefinition(join(callback, "jr.yaml")), [defaultCallbackFile]);
const defaultCallback = await unpackPlugin(defaultCallbackFile, at("unpacked-default-callback"));
assert.deepEqual(parse(await readFile(join(defaultCallback, "jr.yaml"), "utf8")).plugins.refresh,
  { package: "fixture-refresh", optional: true });
await packPlugin(await readProjectDefinition(join(callback, "jr.yaml")), [callbackFile], { entries: { cli: ["tool"] } });
await writeFile(join(callback, "fresh.yaml"), 'run: {$refresh.go: {}}');
await rejectsWithoutPackage(callback, at("optional-direct.tgz"), /refresh.go.*未安装/);
await writeFile(join(callback, "fresh.yaml"), 'run: {$worker: {ordinary: {$refresh.go: {}}, via: {$refresh.go: {}}}}');
await rejectsWithoutPackage(callback, at("optional-slot.tgz"), /refresh.go.*未安装/, { entries: { cli: ["tool"] } });
await rename(callback, at("retired-callback"));
for (const installed of [false, true]) {
  const consumer = at("consumer-" + installed);
  const modules = join(consumer, "node_modules");
  const staged = await unpackPlugin(callbackFile, modules);
  const provider = join(modules, "fixture-callback");
  await rename(staged, provider);
  const manifest = parse(await readFile(join(provider, "jr.yaml"), "utf8"));
  assert.equal(manifest.commands, undefined);
  assert.equal(manifest.devPlugins, undefined);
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
  files: ["jr.yaml", "lib/jr.yaml", "lib/ok.mjs", "lib/bad.mjs", "lib/public.ts"] };
await writeJson(join(mount, "package.json"), mountPkg);
await writeJson(join(mount, "jr.yaml"), { plugins: { lib: "./lib/jr.yaml" }, exports: { cli: {
  tool: { commands: { action: "$lib.ok", snippet: "lib#/defs/snippet", converted: "lib#cli/public" } },
} } });
await writeJson(join(child, "jr.yaml"), {
  commands: { author: "./dev.yaml" }, devPlugins: { dev: "./dev.mjs" },
  defs: { snippet: { call: "./snippet.mjs" } },
  exports: { actions: { ok: "./ok.mjs", bad: "./bad.mjs" }, cli: { public: { call: "./public.ts" } } },
});
await writeFile(join(child, "ok.mjs"), 'export default () => "ok";');
await writeFile(join(child, "snippet.mjs"), 'export default () => "snippet";');
await writeFile(join(child, "public.ts"), 'export default (): string => "converted";');
const requested = { entries: { cli: ["tool"] } };
await rejectsWithoutPackage(mount, at("missing-child-export.tgz"), /插件包缺少 .*lib[/\\]bad.mjs/, requested);
await writeFile(join(child, "bad.mjs"), 'export default () => "other";');
await rejectsWithoutPackage(mount, at("missing-mounted-fragment.tgz"), /插件包缺少 .*lib[/\\]snippet.mjs/, requested);
mountPkg.files.push("lib/snippet.mjs");
await writeJson(join(mount, "package.json"), mountPkg);
const mountFile = at("mount.tgz");
await packPlugin(await readProjectDefinition(join(mount, "jr.yaml")), [mountFile], requested);
const mounted = await unpackPlugin(mountFile, at("unpacked-mount"));
await rename(mount, at("retired-mount"));
const childDoc = parse(await readFile(join(mounted, "lib", "jr.yaml"), "utf8"));
assert.equal(childDoc.commands, undefined);
assert.equal(childDoc.devPlugins, undefined);
assert.ok(childDoc.exports.actions.bad);
for (const [command, expected] of [["action", "ok"], ["snippet", "snippet"], ["converted", "converted"]]) {
  const result = invoke(mounted, "tool", command);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), expected);
}
console.log("插件包验证了实际依赖来源、缺席回调、挂载闭包和无作者字段的交付清单。");
