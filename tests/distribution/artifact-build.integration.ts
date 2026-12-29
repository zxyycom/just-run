// node tests/distribution/artifact-build.integration.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifact, parseArtifact } from "../../plugins/distribution/artifact.ts";
import { authorCommand } from "../../plugins/build/author.ts";
import { publish } from "../../plugins/build/index.ts";
import { publishFeed } from "../../plugins/build/release.ts";
import { readDescription } from "../../plugins/declarations/artifact.ts";
import { readDocument, readJson } from "../../plugins/dsl/document.ts";
import { object } from "../../plugins/contracts/model.ts";
import { loadActions, runComposition } from "../../plugins/local/requests.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { serviceEntries } from "../../plugins/declarations/services.ts";

await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-artifact-build-"));
const project = join(tmp.path, "project");
const out = join(tmp.path, "out");
await mkdir(project);
await writeFile(join(project, "jr.yaml"), `exports:
  cli: {one: ./one.mjs, two: ./two.mjs}
  actions: {answer: ./answer.mjs}
`);
await writeFile(join(project, "one.mjs"), 'console.log("one");\n');
await writeFile(join(project, "two.mjs"), 'import "./missing.mjs";\n');
await writeFile(join(project, "answer.mjs"), 'export default () => 42;\n');
const result = await artifact({ directory: project, out, entries: { cli: ["one"] } });
assert.equal(result.target, "build");
assert.equal(result.path, out);
assert.deepEqual(result.entries, { cli: ["one"] });
assert.deepEqual(result.files, ["one.mjs"]);
assert.equal(execFileSync(process.execPath, [join(out, "one.mjs")], { encoding: "utf8" }).trim(), "one");
const report = JSON.parse(await readFile(join(out, "build.json"), "utf8"));
assert.deepEqual(Object.keys(report.exports.cli), ["one"]);
assert.equal(report.exports.actions, undefined);
const failed = join(tmp.path, "failed");
await assert.rejects(artifact({ directory: project, out: join(failed, "out"), entries: { cli: ["one", "two"] } }),
  /two\.mjs.*Bun 构建失败/);
await assert.rejects(stat(failed), { code: "ENOENT" });
await assert.rejects(artifact({ directory: project, out: join(tmp.path, "bad"), entries: { cli: ["missing"] } }), /入口不存在/);
await assert.rejects(artifact({ directory: project, packages: { example: "external" } }), /自足/);
await assert.rejects(artifact({ directory: project, target: "bundle" }), /out 和 jr/);
console.log("artifact-build: ok");

// 同一可选回调：完整版带实现，精简版不受安装状态影响。
const optional = join(tmp.path, "optional");
const dep = join(optional, "node_modules", "extra");
await mkdir(dep, { recursive: true });
await writeFile(join(optional, "package.json"), JSON.stringify({ dependencies: { extra: "1.0.0" } }));
await writeFile(join(optional, "jr.yaml"), `name: fixture
version: 1.0.0
description: fixture
defaultAction: answer
plugins:
  read: {module: ./read.mjs, slots: [/args], callbacks: {/refresh: {}}}
  extra: {package: extra, optional: true}
exports: {cli: {check: ./check.yaml}, actions: {answer: ./answer.mjs}}
`);
await writeFile(join(optional, "answer.mjs"), "export default () => 42;\n");
await writeFile(join(optional, "check.yaml"), 'run: {$read: {args: {$input: {}}, refresh: {$extra.refresh: {}}}}\n');
await writeFile(join(optional, "read.mjs"), 'export default async ({args, refresh}, ctx) => (await ctx.get(args))[0] === "refresh" ? ctx.call(refresh, {}) : "local";\n');
await writeFile(join(dep, "package.json"), '{"name":"extra","version":"1.0.0"}');
await writeFile(join(dep, "jr.yaml"), 'name: extra\nversion: 1.0.0\nexports: {actions: {refresh: ./refresh.mjs}}\n');
await writeFile(join(dep, "refresh.mjs"), 'export default () => "remote";\n');
const full = join(tmp.path, "full");
const mini = join(tmp.path, "mini");
const included = await artifact({ directory: optional, out: full });
assert.equal(included.target, "build");
assert.deepEqual(included.bindings, { extra: "include" });
const fullFiles = (await readdir(full)).sort();
const fullReport = await readFile(join(full, "build.json"));
await assert.rejects(artifact({ directory: optional, out: full, entries: { actions: ["answer"] },
  bindings: { extra: "include" } }), /extra.*未引用/);
assert.deepEqual((await readdir(full)).sort(), fullFiles);
assert.deepEqual(await readFile(join(full, "build.json")), fullReport);
// 精简版只核对被省略依赖的来源，不需要它的动作声明有效。
await writeFile(join(dep, "jr.yaml"), "defaultAction: absent\nexports: {actions: {refresh: ./refresh.mjs}}\n");
const trimmed = await artifact({ directory: optional, out: mini, entries: { cli: ["check"] }, bindings: { extra: "omit" } });
assert.equal(trimmed.target, "build");
assert.deepEqual(trimmed.bindings, { extra: "omit" });
const feed = join(tmp.path, "feed");
await publish({ file: join(optional, "jr.yaml"), args: [mini, feed] });
const release = await readDocument(join(feed, "jr.yaml"));
assert(object(release));
assert.equal(release.defaultAction, undefined);
assert(!object(release.plugins) || !Object.hasOwn(release.plugins, "extra"));
const call = (dir: string, ...args: string[]) => execFileSync(process.execPath, [join(dir, "check.mjs"), ...args], { encoding: "utf8", stdio: "pipe" }).trim();
assert.equal(call(mini), '"local"');
assert.throws(() => call(mini, "refresh"), {
  status: 1, stdout: "", stderr: /^[^\n]*extra.*未安装\n$/,
});
const originalManifest = await readFile(join(optional, "jr.yaml"), "utf8");
await writeFile(join(dep, "jr.yaml"), `name: extra
version: 1.0.0
exports:
  actions: {refresh: ./refresh.mjs}
  cli: {remote: {commands: {refresh: $refresh}}}
`);
await writeFile(join(optional, "jr.yaml"), `plugins: {extra: {package: extra, optional: true}}
exports: {cli: {remote: "extra#cli/remote"}}
`);
await assert.rejects(artifact({ directory: optional, out: join(tmp.path, "mount-conflict"), bindings: { extra: "omit" } }), /省略.*extra.*冲突/);
await writeFile(join(optional, "jr.yaml"), originalManifest);
await writeFile(join(optional, "check.yaml"), 'run: {$extra.refresh: {}}\n');
await assert.rejects(artifact({ directory: optional, out: join(tmp.path, "conflict"), bindings: { extra: "omit" } }), /必需路径.*冲突/);
console.log("artifact-build optional: ok");

await writeFile(join(optional, "check.yaml"), 'run: {$read: {args: {$input: {}}, refresh: {$extra.refresh: {}}}}\n');
// 同一可选包改成开发绑定：已安装也不默认带入；显式选入后恢复原有回调。
const devManifest = originalManifest.replace("optional: true", "optional: true, dev: true");
await writeFile(join(optional, "jr.yaml"), devManifest);
const devOut = join(tmp.path, "dev-callback");
const skipped = await artifact({ directory: optional, out: devOut });
assert.equal(skipped.target, "build");
assert.deepEqual(skipped.bindings, { extra: "omit" });
assert.equal(call(devOut), '"local"');
assert.throws(() => call(devOut, "refresh"), /extra.*未安装/);
await artifact({ directory: optional, out: devOut, bindings: { extra: "include" } });
assert.equal(call(devOut, "refresh"), '"remote"');
await rm(dep, { recursive: true });
await assert.rejects(artifact({ directory: optional, out: devOut, bindings: { extra: "include" } }), /extra.*未安装/);
assert.equal(call(devOut, "refresh"), '"remote"');
await writeFile(join(optional, "jr.yaml"), originalManifest);
assert.equal(call(full, "refresh"), '"remote"');
await assert.rejects(artifact({ directory: optional, out: join(tmp.path, "missing") }), /未安装/);
await assert.rejects(artifact({ directory: optional, entries: { actions: ["answer"] }, bindings: { extra: "include" } }), /extra.*未安装/);
const absent = join(tmp.path, "absent");
await artifact({ directory: optional, out: absent, bindings: { extra: "omit" } });
assert.equal(call(absent), '"local"');
assert.throws(() => call(absent, "refresh"), /extra.*未安装/);
await writeFile(join(optional, "jr.lock"), "{}");
await assert.rejects(artifact({ directory: optional, out: join(tmp.path, "locked"), bindings: { extra: "omit" } }), /jr\.lock/);
await writeFile(join(optional, "jr.lock"), JSON.stringify({ plugins: { extra: {
  source: "./feed/jr.yaml", name: "extra", version: "1.0.0", platform: "default",
  exports: { cli: {}, actions: { refresh: "extra.mjs" } }, plugins: {},
  artifacts: { "extra.mjs": { url: "./extra.mjs", sha256: "a".repeat(64) } },
} } }));
await assert.rejects(artifact({ directory: optional, out: join(tmp.path, "pin-conflict"), bindings: { extra: "omit" } }), /package 与 jr\.lock/);
await rm(join(optional, "jr.lock"));
console.log("artifact-build optional absent: ok");

// 发布的服务、触发规则和默认项应以实际交付的动作集合为准；未使用的本地可选包不是发行依赖。
const partial = join(tmp.path, "partial");
const partialOut = join(tmp.path, "partial-out");
const partialFeed = join(tmp.path, "partial-feed");
await mkdir(partial);
await writeFile(join(partial, "jr.yaml"), `name: partial
description: partial
version: 1.0.0
defaultService: all
defaultAction: extra
plugins: {unused: {package: unused, optional: true}}
resources: [./README.md]
exports:
  custom: {actions: [extra], commands: [null, false]}
  cli: {tool: {module: ./tool.mjs, extra: {commands: [nested], raw: {$ref: "#/description"}}}}
  actions: {answer: ./actions.mjs#answer, extra: ./actions.mjs#extra}
  services:
    one: {actions: [answer], triggers: [needed]}
    all: {actions: [answer, extra], triggers: [unselected]}
  triggers:
    needed: {objects: [one], when: {event: change}, request: {run: {$answer: {}}}}
    unselected: {objects: [one], when: {event: change}, request: {run: {$extra: {}}}}
`);
await writeFile(join(partial, "package.json"), '{"optionalDependencies":{"unused":"1.0.0"}}');
await writeFile(join(partial, "tool.mjs"), 'console.log("tool");');
await writeFile(join(partial, "actions.mjs"), 'export const answer = () => 42; export const extra = () => 1;');
await writeFile(join(partial, "README.md"), "delivered");
const partialBuild = await artifact({ directory: partial, out: partialOut, entries: { cli: ["tool"], actions: ["answer"] } });
assert.equal(partialBuild.target, "build");
assert.deepEqual(partialBuild.entries, { cli: ["tool"], actions: ["answer"], services: ["one"], triggers: ["needed"] });
assert.deepEqual(partialBuild.resources, ["README.md"]);
assert.equal(await readFile(join(partialBuild.path, "README.md"), "utf8"), "delivered");
await publish({ file: join(partial, "jr.yaml"), args: [partialOut, partialFeed] });
for (const file of [join(partialFeed, "jr.yaml"), join(partialFeed, "1.0.0", "jr.yaml")]) {
  const doc = await readDocument(file);
  assert(object(doc) && object(doc.exports) && object(doc.exports.actions) && object(doc.exports.triggers));
  assert.deepEqual(Object.keys(doc.exports.actions), ["answer"]);
  assert.deepEqual([...serviceEntries(doc, file)], [["one", { actions: ["answer"], triggers: ["needed"] }]]);
  assert.deepEqual(Object.keys(doc.exports.triggers), ["needed"]);
  assert.deepEqual(doc.exports.custom, { actions: ["extra"], commands: [null, false] });
  assert.deepEqual(doc.exports.cli, { tool: {
    module: "tool.mjs", extra: { commands: ["nested"], raw: { $ref: "#/description" } },
  } });
  assert.equal(doc.defaultAction, undefined);
  assert.equal(doc.defaultService, undefined);
  assert(!object(doc.plugins) || !Object.hasOwn(doc.plugins, "unused"));
}
// 即使拿到旧的悬空构建记录，也不能提交版本或占用版本号。
const buildRecordFile = join(partialOut, "build.json");
const stale = JSON.parse(await readFile(buildRecordFile, "utf8"));
stale.exports.services.one.actions.push("extra");
await writeFile(buildRecordFile, JSON.stringify(stale));
const invalidFeed = join(tmp.path, "invalid-feed");
await assert.rejects(publish({ file: join(partial, "jr.yaml"), args: [partialOut, invalidFeed] }), /services\.one\.actions.*extra/);
await assert.rejects(stat(invalidFeed), { code: "ENOENT" });
console.log("artifact-build service publication: ok");

// 同一个包的实际来源不能从别名或包名猜测。直接静态导入也属于必需路径。
const sources = join(tmp.path, "sources");
const sourceDep = join(sources, "node_modules", "extra");
const vendor = join(tmp.path, "vendor");
const vendorDep = join(vendor, "node_modules", "extra");
for (const [folder, packageDir, version] of [[sources, sourceDep, "1.0.0"], [vendor, vendorDep, "2.0.0"]]) {
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(folder, "package.json"), JSON.stringify({ dependencies: { extra: version } }));
  await writeFile(join(packageDir, "package.json"), JSON.stringify({ name: "extra", version, type: "module", main: "main.mjs" }));
  await writeFile(join(packageDir, "jr.yaml"), "exports: {actions: {run: ./main.mjs}}");
  await writeFile(join(packageDir, "main.mjs"), "export default () => " + JSON.stringify(version) + ";");
}
await writeFile(join(vendor, "jr.yaml"), "plugins: {extra: {package: extra}}\nexports: {cli: {run: {call: $extra.run}}}");
await writeFile(join(sources, "jr.yaml"), `plugins:
  extra: {package: extra, optional: true}
  shared: {package: extra}
  extra.local: ./local.mjs
  vendor: ../vendor/jr.yaml
  broken: ../missing/jr.yaml
exports:
  cli:
    local: {call: $extra.local}
    remote: vendor#cli/run
    shared: {call: $shared.run}
    static: ./static.mjs
    unselected: broken#cli/run
`);
await writeFile(join(sources, "local.mjs"), 'export default () => "local";');
await writeFile(join(sources, "static.mjs"), 'import run from "extra"; console.log(run());');
const sourceOut = join(tmp.path, "source-out");
const selectSources = (cli: string[]) =>
  artifact({ directory: sources, out: sourceOut, entries: { cli }, bindings: { extra: "omit" } });
await assert.rejects(selectSources(["shared"]), /\$shared\.run.*省略.*extra.*共享来源/);
await assert.rejects(selectSources(["static"]), /static\.mjs.*省略.*extra.*共享来源/);
await assert.rejects(selectSources(["unselected"]), /broken.*缺|broken.*找不到/);
await assert.rejects(artifact({ directory: sources, out: sourceOut, entries: { cli: ["remote"] },
  packages: { extra: "inline" } }), /extra.*未将该包/);
const inlineOut = join(tmp.path, "inline-out");
const sourceBuild = await artifact({ directory: sources, out: inlineOut, entries: { cli: ["static"] },
  packages: { extra: "inline" } });
assert.equal(sourceBuild.target, "build");
assert.deepEqual(sourceBuild.packages, { extra: "inline" });
await selectSources(["local", "remote"]);
await rename(sources, join(tmp.path, "sources-away"));
await rename(vendor, join(tmp.path, "vendor-away"));
for (const [dir, name, expected] of [[sourceOut, "local", "local"], [sourceOut, "remote", "2.0.0"], [inlineOut, "static", "1.0.0"]]) {
  assert.equal(execFileSync(process.execPath, [join(dir, name + ".mjs")], { encoding: "utf8" }).trim(), expected);
}
console.log("artifact-build dependency sources: ok");

assert.equal(parseArtifact({ target: "bundle", out: "/tmp/archive.mjs", jr: "/tmp/jr" }).target, "bundle");
assert.throws(() => parseArtifact({ target: null, directory: project }), /target/);
assert.throws(() => parseArtifact({ directory: project, entries: new Map([["cli", ["read"]]]) }), /entries/);
assert.throws(() => parseArtifact({ directory: project, bindings: new Map([["extra", "omit"]]) }), /bindings/);
assert.throws(() => parseArtifact({ target: "bundle", out: "", jr: "/tmp/jr" }), /out/);
assert.throws(() => parseArtifact({ target: "bundle", out: "/tmp/a", jr: "/tmp/jr", config: "site.json" }), /config 需要 directory/);
const custom = join(tmp.path, "custom");
await mkdir(custom);
await writeFile(join(custom, "jr.yaml"), `name: author
description: 作者命令和临时发行
version: 1.0.0
plugins: {echo: {module: ./echo.mjs, dev: true}}
commands: {build: ./custom.yaml, publish: ./custom.yaml}
exports: {cli: {one: ./one.mjs}}
`);
await writeFile(join(custom, "echo.mjs"), 'export default x => x;\n');
await writeFile(join(custom, "one.mjs"), 'console.log("one");\n');
await writeFile(join(custom, "custom.yaml"), 'run: {$input: {}}\n');
const customResult = await authorCommand(join(custom, "jr.yaml"), "build", ["--flag", "extra"]);
assert.deepEqual(customResult, { file: join(custom, "jr.yaml"), args: ["--flag", "extra"] });
// 默认目录属于作者项目，动作不分派作者的 build 和 publish 请求。
const trial = { directory: custom };
const version = "2.0.0-rc.1";
await artifact({ ...trial, version });
await assert.rejects(publishFeed(trial), /构建记录不匹配/);
const released = await publishFeed({ ...trial, version });
assert.equal(released.manifest, join(custom, "feed", "jr.yaml"));
assert.partialDeepStrictEqual(await readDocument(released.manifest), { name: "author", version });
await assert.rejects(publishFeed({ ...trial, version }), /版本已存在/);
assert.partialDeepStrictEqual(await readDocument(join(custom, "jr.yaml")), { version: "1.0.0" });
console.log("artifact-build author dispatch: ok");

const builderManifest = join(import.meta.dirname, "../../plugins/distribution/jr.yaml");
const exposed = await listEntries(builderManifest, undefined, undefined, "action");
for (const name of ["build", "checksums", "publish", "version"]) {
  assert(exposed.some(entry => entry.name === name), "公开动作查询缺少 " + name);
}
const host = join(tmp.path, "host");
await mkdir(host);
await writeFile(join(host, "jr.yaml"), JSON.stringify({ plugins: { builder: builderManifest } }));
const request = join(host, "request.yaml");
await writeFile(request, JSON.stringify({ run: { "$builder.build": { directory: custom, out: join(tmp.path, "action") } } }));
const { registry } = await loadActions(join(host, "jr.yaml"));
const actionResult = await runComposition(request, {}, registry);
assert(object(actionResult));
assert.equal(actionResult.target, "build");
assert.equal(actionResult.path, join(tmp.path, "action"));
const marker = join(host, "after-build");
await writeFile(join(host, "sequence.mjs"), `import { writeFile } from "node:fs/promises";
export default async ({build, options}, ctx) => {
  const artifact = await ctx.call(build, options);
  await writeFile(${JSON.stringify(marker)}, artifact.path);
  return artifact.path;
};`);
await writeFile(join(host, "jr.yaml"), JSON.stringify({ plugins: {
  builder: builderManifest, sequence: { module: "./sequence.mjs", callbacks: { "/build": {} } },
} }));
const { registry: chain } = await loadActions(join(host, "jr.yaml"));
const options = { directory: optional, out: join(tmp.path, "chain"), entries: { actions: ["answer"] } };
const sequence = (options: object) => writeFile(request, JSON.stringify({ run: { $sequence: { build: { "$builder.build": {} }, options } } }));
await sequence({ ...options, bindings: { extra: "include" } });
await assert.rejects(runComposition(request, {}, chain), /extra.*未安装/);
await assert.rejects(stat(marker), { code: "ENOENT" });
await sequence(options);
assert.equal(await runComposition(request, {}, chain), options.out);
assert.equal(await readFile(marker, "utf8"), options.out);
console.log("artifact-build public action: ok");
const trees = join(tmp.path, "trees");
await mkdir(trees);
await writeFile(join(trees, "jr.yaml"), `defaultCli: a
defaultAction: say
exports:
  actions: {say: ./say.mjs}
  cli:
    a: {commands: {say: $say}}
    b: {commands: {say: $say}, extra: {commands: [data]}}
`);
await writeFile(join(trees, "say.mjs"), 'export default () => "selected";\n');
const treeOut = join(tmp.path, "tree-out");
await artifact({ directory: trees, out: treeOut, entries: { cli: ["b"] } });
const treeReport = await readJson(join(treeOut, "build.json"));
assert(object(treeReport) && object(treeReport.exports) && object(treeReport.exports.cli));
assert.partialDeepStrictEqual(treeReport.exports.cli.b, { module: "b.mjs", extra: { commands: ["data"] } });
assert(object(treeReport.exports.cli.b) && !Object.hasOwn(treeReport.exports.cli.b, "commands"));
assert.equal(execFileSync(process.execPath, [join(treeOut, "b.mjs"), "say"], { encoding: "utf8" }).trim(), 'selected');
const trimmedTree = await readDescription(join(treeOut, "b.mjs"), "b", ["say"]);
assert(trimmedTree && trimmedTree.binding?.kind === "action");
assert.equal(trimmedTree.defaultCli, undefined);
assert.equal(trimmedTree.defaultAction, undefined);
assert.equal(trimmedTree.binding.action, undefined);
await artifact({ directory: trees, out: treeOut });
assert.partialDeepStrictEqual(await readDescription(join(treeOut, "b.mjs"), "b", ["say"]), {
  defaultCli: "a", defaultAction: "say", binding: { kind: "action", action: "say" },
});
console.log("artifact-build selected defaults and bindings: ok");
const packProject = join(tmp.path, "pack-project");
await mkdir(packProject);
await writeFile(join(packProject, "package.json"), JSON.stringify({
  name: "fixture-builder", version: "1.0.0", type: "module", files: ["jr.yaml", "actions.mjs", "run.ts", "lib.yaml"],
}));
await writeFile(join(packProject, "lib.yaml"), `exports:
  cli: {pick: {call: ./actions.mjs#one}, hidden: {call: ./actions.mjs#two}}
`);
await writeFile(join(packProject, "jr.yaml"), `name: fixture-builder
version: 1.0.0
plugins: {run.ts: ./lib.yaml}
exports:
  cli:
    run: {module: ./run.ts, extra: ./run.ts}
    tree: {commands: {go: $one}, extra: ./run.ts}
    box: {commands: "run.ts#cli", call: ./run.ts#cli}
  actions: {one: ./actions.mjs#one, two: ./actions.mjs#two}
`);
await writeFile(join(packProject, "run.ts"), "export const cli = () => 33;");
await writeFile(join(packProject, "actions.mjs"), 'export const one = () => 1; export const two = () => 2;\n');
const archive = join(tmp.path, "fixture.tgz");
const packed = await artifact({ target: "pack", directory: packProject, out: archive, entries: { actions: ["one"], cli: ["run", "tree", "box"] } });
assert.equal(packed.target, "pack");
assert.equal(packed.path, archive);
assert.deepEqual(packed.entries.actions, ["one"]);
const unpack = join(tmp.path, "unpack");
await mkdir(unpack);
execFileSync("tar", ["-xzf", archive, "-C", unpack]);
const packedManifest = await readDocument(join(unpack, "package", "jr.yaml"));
assert(object(packedManifest) && object(packedManifest.exports) && object(packedManifest.exports.actions));
assert.deepEqual(Object.keys(packedManifest.exports.actions), ["one"]);
const packedCli = packedManifest.exports.cli;
assert(object(packedCli) && object(packedCli.run) && typeof packedCli.run.module === "string");
assert.match(packedCli.run.module, /\.mjs$/);
assert.equal(packedCli.run.extra, "./run.ts");
assert.deepEqual(packedCli.tree, { commands: { go: "$one" }, extra: "./run.ts" });
// 挂载别名和本地调用按路径归一后相同，只有调用应指向编译产物。
assert(object(packedCli.box) && typeof packedCli.box.call === "string");
assert.equal(packedCli.box.commands, "run.ts#cli");
assert.match(packedCli.box.call, /\.mjs#cli$/);
console.log("artifact-build pack dispatch: ok");

// 顶层整组挂载与本地声明共用一张表。选一个挂载名不能把其余命令重新公开。
const script = { description: "local", extra: { commands: [null, 6] } };
await writeFile(join(packProject, "jr.yaml"), JSON.stringify({
  plugins: { lib: "./lib.yaml" },
  exports: { cli: { $merge: ["lib#cli", { run: { module: "./run.ts", ...script } }] } },
}));
const merged = await artifact({ directory: packProject, out: join(tmp.path, "merged"), entries: { cli: ["run", "pick"] } });
const mergedReport = await readJson(join(merged.path, "build.json"));
assert(object(mergedReport) && object(mergedReport.exports) && object(mergedReport.exports.cli));
assert.deepEqual(mergedReport.exports.cli.run, { module: "run.mjs", ...script });
const picked = await artifact({ directory: packProject, target: "pack", out: join(tmp.path, "picked.tgz"), entries: { cli: ["pick"] } });
assert.equal(picked.target, "pack");
assert.deepEqual(picked.entries.cli, ["pick"]);
const moved = join(tmp.path, "picked");
await mkdir(moved);
execFileSync("tar", ["-xzf", picked.path, "-C", moved]);
await rename(packProject, join(tmp.path, "author-away"));
assert.deepEqual((await listEntries(join(moved, "package", "jr.yaml"))).map(entry => entry.name), ["pick"]);
