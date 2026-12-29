import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { object } from "@just-run/contracts/values";
import { maxDocumentBytes, readJson } from "@just-run/dsl/document";
import { resolveRelease, selectedManifest } from "@just-run/sources/release";
import { authorCommand } from "../../plugins/build/author.ts";
import { readInvocation } from "../../plugins/build/inputs.ts";
import { publishFeed } from "../../plugins/build/release.ts";
import { parseArtifact } from "../../plugins/distribution/artifact.ts";
import { bundleCommand } from "../../plugins/distribution/commands.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("作者请求只展开选中的命令；内置构建和发布仍检查完整清单", async t => {
  const { put, file } = await projectWorkspace(t);
  const directory = file("author");
  const source = {
    exports: { cli: { broken: { $ref: "#/missing" } } },
    plugins: { echo: { module: "./echo.mjs", slots: ["/invocation"], dev: true } },
    commands: "$/defs/tasks",
  };
  const tasks = { build: "./build.yaml", pack: "./pack.yaml", publish: "./publish.yaml", bundle: "./bundle.yaml" };
  const commands = { ...tasks, audit: { $ref: "#/absentAudit" } };
  const path = await put("author/jr.yaml", { ...source, defs: { tasks: commands } });
  for (const name of Object.keys(tasks)) {
    await put("author/" + name + ".yaml", { run: { $echo: { name, invocation: { $input: {} } } } });
  }
  await put("author/echo.mjs", "export default async ({name, invocation}, ctx) => ({name, invocation: await ctx.get(invocation)});");
  const args = ["--author", "two words"];
  for (const name of ["build", "pack", "publish"]) {
    assert.deepEqual(await authorCommand(path, name, args), { name, invocation: { file: path, args } });
  }
  const result = await bundleCommand({ in: directory, out: "app", jr: "dist", config: "site.yaml" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    name: "bundle", invocation: { file: path, args: ["app", "--jr", "dist", "--in", directory, "--config", "site.yaml"] },
  });

  await assert.rejects(authorCommand(path, "audit", []), /absentAudit/);
  await put("author/jr.yaml", { commands: { audit: commands.audit } });
  await assert.rejects(authorCommand(path, "build", []), /absentAudit/);
  await put("author/jr.yaml", { ...source, commands: {} });
  for (const name of ["build", "publish"]) await assert.rejects(authorCommand(path, name, []), /missing/);
  await put("author/jr.yaml", { ...source, commands: { build: false } });
  await assert.rejects(authorCommand(path, "build", []), /commands\.build/);
  await put("author/jr.yaml", { ...source, commands: [] });
  await assert.rejects(authorCommand(path, "build", []), /commands.*具名对象/);
});

test("作者调用的清单必须是绝对路径，槽位缺失或冲突时不取值", async () => {
  let reads = 0;
  const ctx = { action: "release", async get() {
    reads++;
    return { file: "./jr.yaml", args: [] };
  } };
  await assert.rejects(readInvocation({}, ctx), /invocation.*槽位/);
  await assert.rejects(readInvocation({ invocation: {}, project: {} }, ctx), /invocation.*project/);
  assert.equal(reads, 0);
  await assert.rejects(readInvocation({ invocation: {} }, ctx), /invocation.*绝对路径/);
  await assert.rejects(readInvocation({ project: {} }, ctx), /invocation.*绝对路径/);
});

test("构建、制包和离线交付只归一化目录输入，旧请求保持原样，拒绝并列字段", () => {
  for (const target of ["build", "pack", "bundle"]) {
    const options = target === "bundle" ? { target, out: "app.mjs", jr: "dist" } : { target };
    const legacy = Object.freeze({ ...options, project: "source" });
    const parsed = parseArtifact(legacy);
    assert.equal(parsed.directory, "source");
    assert(!Object.hasOwn(parsed, "project"));
    assert.deepEqual(parsed, parseArtifact({ ...options, directory: "source" }));
    assert.throws(() => parseArtifact({ ...legacy, directory: "source" }), /directory.*project/);
  }
});

test("作者适配动作按槽读取调用，旧请求仍可构建且不回写，发布目录新旧键冲突时拒绝", async t => {
  const { file, put } = await projectWorkspace(t);
  const builder = join(import.meta.dirname, "../../plugins/build/index.ts");
  const path = await put("author/jr.yaml", {
    name: "book", version: "1.0.0", description: "读书",
    commands: { build: "./build.yaml", publish: "./publish.yaml" },
    plugins: {
      pack: { module: builder + "#pack", slots: ["/project"], dev: true },
      release: { module: builder + "#release", slots: ["/invocation"], dev: true },
    },
    exports: { cli: { read: "./read.mjs" } },
  });
  await put("author/read.mjs", "console.log(42);");
  const legacy = "run: {$pack: {project: {$input: {}}}}";
  const request = await put("author/build.yaml", legacy);
  const directory = file("author"), dir = file("dist"), feed = file("feed");
  assert.partialDeepStrictEqual(await authorCommand(path, "build", [dir]), { directory: dir });
  assert.equal(await readFile(request, "utf8"), legacy);
  await put("author/publish.yaml", "run: {$release: {invocation: {$input: {}}}}");
  assert.partialDeepStrictEqual(await authorCommand(path, "publish", [dir, feed]), { manifest: join(feed, "jr.yaml") });
  await assert.rejects(publishFeed({ directory, project: directory, dir, feed }), /directory.*project/);
  await assert.rejects(publishFeed({ project: directory, dir, feed }), /版本已存在/);
});

test("构建记录的输入图超过请求字节和节点上限，仍可发布并选中小清单", async t => {
  const { path, file, put } = await projectWorkspace(t);
  const source = await put("jr.yaml", {
    name: "book", version: "1.0.0", description: "读书",
    exports: { actions: { read: "./read.mjs" }, catalog: { shelf: 3 } },
  });
  await put("read.mjs", "export default x => x;");
  await authorCommand(source, "build", []);
  // 只放大溯源数据，不创建十万个模块，也不改变要发布的声明和制品。
  const report = await readJson(file("dist/build.json"));
  assert(object(report) && object(report.files) && object(report.files["read.mjs"]));
  report.files["read.mjs"].inputs = Array.from({ length: 100_000 }, (_, i) => i + ".mjs");
  const text = JSON.stringify(report);
  assert(Buffer.byteLength(text) > maxDocumentBytes);
  await put("dist/build.json", text);
  const { manifest } = await publishFeed({ directory: path });
  const { doc, file: selected } = await selectedManifest(manifest);
  assert.equal(selected, file("feed/1.0.0/jr.yaml"));
  assert.deepEqual(doc.exports, { actions: { read: "read.mjs" }, catalog: { shelf: 3 } });
});

test("发布检查实际交付的动作声明和回调契约，不加载实现，失败后可重试同一版本", async t => {
  const { path, file, put } = await projectWorkspace(t);
  const source = await put("jr.yaml", {
    name: "book", version: "1.0.0", description: "读书",
    exports: { actions: { read: { module: "./read.mjs", hosted: true } } },
  });
  await put("read.mjs", 'throw new Error("不能加载作者模块"); export default x => x;');
  await authorCommand(source, "build", []);
  const report = await readJson(file("dist/build.json"));
  assert(object(report) && object(report.exports) && object(report.exports.actions));
  const actions = report.exports.actions;
  const action = actions.read;
  assert(object(action));
  async function rejectPublication(reason: RegExp) {
    await put("dist/build.json", report);
    await assert.rejects(publishFeed({ directory: path }), reason);
    await assert.rejects(lstat(file("feed/jr.yaml")), { code: "ENOENT" });
    await assert.rejects(lstat(file("feed/1.0.0")), { code: "ENOENT" });
  }
  // 这个引用在索引中可展开，选中版本后却没有 versions。
  actions.read = { ...action, version: { $ref: "#/versions/1.0.0" } };
  await rejectPublication(/1\.0\.0[/\\]jr\.yaml.*引用不存在.*#\/versions\/1\.0\.0/);
  actions.read = { ...action, hosted: "yes" };
  await rejectPublication(/exports\.actions\.read\.hosted.*布尔值/);
  actions.read = { ...action, callbacks: { "/next": { resultSchema: { type: "invalid" } } } };
  await rejectPublication(/exports\.actions\.read\.callbacks.*\/next.*resultSchema.*编译失败/);
  actions.read = action;
  await put("dist/build.json", report);
  const { manifest } = await publishFeed({ directory: path });
  const { doc } = await selectedManifest(manifest, "1.0.0");
  assert.partialDeepStrictEqual(doc.exports, { actions: { read: { hosted: true } } });
});

test("发行索引可读但版本清单超限时，保留旧版且不占用新版本", async t => {
  const { path, file, put } = await projectWorkspace(t);
  const lib = "export default () => 1;";
  await put("lib.mjs", lib);
  await put("lib.yaml", {
    name: "lib", version: "1.0.0", exports: { actions: { run: "lib.mjs" } },
    artifacts: { default: { "lib.mjs": { url: "./lib.mjs", sha256: hash("sha256", lib) } } },
  });
  // 每个别名在版本目录都多一级 ../，使版本清单比带两条版本记录的索引更长。
  const plugins = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["lib" + i, "./lib.yaml"]));
  async function publish(version: string, description: string) {
    await put("read.mjs", "export default () => " + JSON.stringify(version) + ";");
    const source = await put("jr.yaml", {
      name: "book", version, description, plugins, exports: { actions: { read: "./read.mjs" } },
    });
    await authorCommand(source, "build", []);
    return publishFeed({ directory: path });
  }
  const { manifest } = await publish("1.0.0", "x");
  const entries = (await readdir(file("feed"))).sort();
  const index = await readFile(manifest, "utf8");
  const previous = file("feed/1.0.0/jr.yaml");
  const snapshot = await readFile(previous, "utf8");
  // 替换原来 1 字节的描述，让新版本清单正好多出 1 字节。
  const description = "x".repeat(maxDocumentBytes - Buffer.byteLength(snapshot) + 2);
  await assert.rejects(publish("2.0.0", description), /2\.0\.0[/\\]jr\.yaml.*1 MiB/);
  assert.equal(await readFile(manifest, "utf8"), index);
  assert.equal(await readFile(previous, "utf8"), snapshot);
  assert.deepEqual((await readdir(file("feed"))).sort(), entries);
  const selected = await selectedManifest(manifest, "1.0.0");
  assert.equal(selected.file, previous);
  const pin = await resolveRelease(selected.doc, selected.file);
  const { url, sha256 } = pin.artifacts["read.mjs"];
  assert.equal(hash("sha256", await readFile(join(dirname(selected.file), url))), sha256);
});
