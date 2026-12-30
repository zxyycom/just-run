import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { describe, entry } from "../../plugins/declarations/inspect.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { artifact } from "../../plugins/build/artifact.ts";
import { publishFeed } from "../../plugins/build/release.ts";
import { documentMapper } from "../../plugins/build/resources.ts";
import { stageReleases } from "../../plugins/delivery/releases.ts";
import { readJson } from "../../plugins/dsl/document.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { deps, install } from "../../plugins/manager/index.ts";
import { object } from "../../plugins/contracts/model.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("包内挂载的 defs 按交付来源查改名页，旧包不猜同名页，显式入口映射优先", async t => {
  const { put } = await projectWorkspace(t);
  const snippet = { call: "./run.mjs", docs: "./src.md#打开" };
  const author = { docs: "./README.md#首页", defs: { snippet } };
  const source = await readAll(await put("author/jr.yaml", author));
  const mapper = documentMapper(source, new Map([["README.md", "start.md"], ["src.md", "guide.md"]]));
  const home = await put("pkg/start.md", "首页");
  const guide = await put("pkg/guide.md", "改名页");
  await put("pkg/src.md", "同名假页");
  const pack = (keepSources: boolean) => put("pkg/jr.yaml", {
    ...author, resources: ["start.md", "guide.md", "src.md"], documentation: mapper.plugin(keepSources),
    exports: { cli: { explicit: { ...snippet, documentation: { status: "unavailable" } } } },
  });
  const file = await put("jr.yaml", { plugins: { pkg: "./pkg/jr.yaml" }, exports: { cli: {
    read: "pkg#/defs/snippet", other: "pkg#cli/explicit",
  } } });
  assert.deepEqual((await describe({ file: await pack(true) })).documentation,
    { status: "available", entry: home, link: home + "#首页" });
  const read = () => entry({ file, name: "read", kind: "cli" });
  assert.partialDeepStrictEqual(await read(), { docs: { status: "available", entry: guide, link: guide + "#打开" } });
  assert.partialDeepStrictEqual(await queryEntries({ name: "other" }, file), { docs: { status: "unavailable" } });
  await pack(false);
  assert.partialDeepStrictEqual(await read(), { docs: { status: "unknown" } });
});

test("实际构建与本地发行安装保留重映射阅读入口，不执行所查命令", async t => {
  const { put, file, home } = await projectWorkspace(t);
  await put("author/jr.yaml", {
    name: "reader", version: "1.0.0", description: "fixture", resources: "./resources.yaml",
    docs: "./README.md#首页",
    exports: {
      actions: { load: { module: "./run.mjs", version: "3.0.0", docs: "./read.md#动作" } },
      cli: { read: { docs: "./read.md#命令", commands: {
        open: { call: "$load", alias: "o", docs: "./read.md#打开" },
      } } },
    },
  });
  await put("author/resources.yaml", { "docs/start.md": "./README.md", "guide.md": "./read.md" });
  await put("author/README.md", "# Offline guide\n");
  await put("author/read.md", "# Usage\n");
  await put("author/run.mjs", `import { writeFileSync } from "node:fs";
import { join } from "node:path";
writeFileSync(join(process.env.JR_HOME, "loaded"), "yes");
export default () => null;`);
  await put("consumer/jr.yaml", { plugins: { lib: "../home/sources/local/reader/jr.yaml" } });
  const directory = file("author");
  await artifact({ directory });
  await publishFeed({ directory, feed: join(home, "sources/local/reader") });
  await install({ in: file("consumer") });
  await rename(file("author/dist"), file("moved"));
  await rename(file("author"), file("retired"));
  const script = file("moved/read.mjs");
  const source = await readFile(script, "utf8");
  assert(!source.includes(JSON.stringify(directory).slice(1, -1)), "制品泄露作者目录");
  const output = execFileSync(process.execPath, [sourceLauncher, "show", "read", "--artifact", script], {
    cwd: file("consumer"), encoding: "utf8", timeout: 45_000, windowsHide: true,
    env: { JR_INVOKED_AS: "global-jr", JR_HOME: home, HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot },
  });
  const independent: unknown = JSON.parse(output);
  assert(object(independent));
  const page = (entry: string, section: string) => ({ status: "available", entry, link: entry + "#" + section });
  assert.deepEqual(independent.documentation, page(file("moved/docs/start.md"), "首页"));
  assert.deepEqual(independent.docs, page(file("moved/guide.md"), "命令"));
  assert.partialDeepStrictEqual(await queryEntries({ name: "read", artifact: script, path: "o" }),
    { docs: page(file("moved/guide.md"), "打开") });
  // 同字节长度的替换保留有效偏移，不能因为尾标格式损坏而误通过。
  const wrong = source.replace('"fragment":"首页"', '"fragment":"错节"');
  assert(wrong !== source, "缺少可替换的首页章节");
  const tampered = await put("moved/wrong.mjs", wrong);
  await assert.rejects(queryEntries({ name: "read", artifact: tampered }), /文档章节与 docs 不符/);
  const installed = await deps({ in: file("consumer"), alias: "lib" });
  assert(object(installed) && typeof installed.directory === "string");
  const expected = join(installed.directory, "docs/start.md");
  assert.deepEqual(installed.documentation, page(expected, "首页"));
  assert.equal(await readFile(expected, "utf8"), "# Offline guide\n");
  const manifest = join(installed.directory, "jr.yaml");
  assert.deepEqual((await describe({ file: manifest })).documentation, page(expected, "首页"));
  const guide = join(installed.directory, "guide.md");
  const action = { file: manifest, name: "load", kind: "action" };
  assert.partialDeepStrictEqual(await queryEntries({ name: "load", source: "local" }), { docs: { status: "unknown" } });
  assert.partialDeepStrictEqual(await entry(action), { version: "3.0.0", docs: page(guide, "动作") });
  assert.partialDeepStrictEqual(await entry({ file: manifest, name: "read", path: ["o"] }), { docs: page(guide, "打开") });
  const show = () => queryEntries({ from: "lib", name: "read", path: "o" }, file("consumer/jr.yaml"));
  assert.partialDeepStrictEqual(await show(), { docs: page(guide, "打开") });
  assert.equal(await readFile(guide, "utf8"), "# Usage\n");
  await stageReleases(file("consumer"), file("offline"));
  const releases = file("offline/.jr-releases");
  const offline = join(releases, (await readdir(releases))[0]);
  const copy = join(offline, "jr.yaml");
  const leaf = { docs: page(join(offline, "guide.md"), "打开") };
  assert.partialDeepStrictEqual(await entry({ file: copy, name: "read", path: ["open"] }), leaf);
  assert.partialDeepStrictEqual(await queryEntries({ name: "read", path: "open" }, copy), leaf);

  // 不改动缓存可能共享的硬链接。即使文件仍然可读，也必须按锁验证它的内容。
  await rename(guide, guide + ".saved");
  await writeFile(guide, "wrong version");
  await assert.rejects(show(), /guide\.md.*摘要不符/);
  await assert.rejects(entry(action), /guide\.md.*摘要不符/);
  await rename(guide + ".saved", guide);

  // 每次只改一处；仅检查插件首页的实现不能替动作或命令挡住伪造。
  const original = await readJson(manifest);
  assert(object(original) && object(original.exports));
  await writeFile(manifest, JSON.stringify({ ...original, version: "2.0.0" }));
  await assert.rejects(describe({ file: manifest }), /名称或版本与发行锁不一致/);
  await writeFile(manifest, JSON.stringify({ ...original, name: "other" }));
  await assert.rejects(entry(action), /名称或版本与发行锁不一致/);
  await assert.rejects(queryEntries({ name: "read" }, manifest), /名称或版本与发行锁不一致/);
  await writeFile(manifest, JSON.stringify({ ...original, documentation: { status: "unavailable" } }));
  await assert.rejects(describe({ file: manifest }), /文档描述与发行锁不一致/);
  const { actions, cli } = original.exports;
  assert(object(actions));
  const { load } = actions;
  assert(object(load) && object(load.documentation));
  const altered = { ...load, version: "1.0.0" };
  await writeFile(manifest, JSON.stringify({ ...original, exports: { ...original.exports, actions: { load: altered } } }));
  await assert.rejects(entry(action), /load 入口或版本与发行锁不一致/);
  const redirected = { ...load, documentation: { ...load.documentation, entry: "docs/start.md" } };
  await writeFile(manifest, JSON.stringify({ ...original, exports: { ...original.exports, actions: { load: redirected } } }));
  await assert.rejects(entry(action), /文档描述与发行锁不一致/);
  assert(object(cli) && object(cli.read));
  const forged = { ...cli.read, docs: "./read.md#伪造" };
  await writeFile(manifest, JSON.stringify({ ...original, exports: { ...original.exports, cli: { read: forged } } }));
  await assert.rejects(queryEntries({ name: "read" }, manifest), /文档描述与发行锁不一致/);
  await assert.rejects(readFile(join(home, "loaded")), { code: "ENOENT" });
});

test("动态资源仅构建时生成一次，真实来源能定位，生成的同名内容不能冒充源页", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("dynamic/jr.yaml", {
    name: "dynamic", resources: { call: "./generate.mjs" },
    exports: { cli: { read: { call: "./run.mjs", docs: "./guide.md" } } },
  });
  await put("dynamic/README.md", "# Source\n");
  await put("dynamic/guide.md", "# Guide\n");
  await put("dynamic/run.mjs", "export default () => null;");
  await put("dynamic/generate.mjs", `import { appendFileSync } from "node:fs";
import { join } from "node:path";
export default ({ root }) => {
  appendFileSync(join(root, "calls"), "x");
  return { "README.md": { content: "# Generated" }, "docs/start.md": "./guide.md" };
};`);
  await artifact({ directory: file("dynamic") });
  assert.equal(await readFile(file("dynamic/calls"), "utf8"), "x");
  assert.equal(await readFile(file("dynamic/dist/README.md"), "utf8"), "# Generated");
  assert.partialDeepStrictEqual(await describe({ file: manifest }),
    { documentation: { status: "available", entry: file("dynamic/README.md") } });
  const generated = await queryEntries({ name: "read", artifact: file("dynamic/dist/read.mjs") });
  assert.partialDeepStrictEqual(generated, {
    documentation: { status: "unknown" }, docs: { status: "available", entry: file("dynamic/dist/docs/start.md") },
  });
  assert.equal(await readFile(file("dynamic/calls"), "utf8"), "x");
});

test("独立构建的 Declarations 从资源数组交付首页并在仓外运行查询动作", async t => {
  const { put, file, home } = await projectWorkspace(t);
  const manifest = await put("target/jr.yaml", { name: "target", exports: { actions: { read: "./run.mjs" } } });
  await put("target/README.md", "# Target\n");
  const directory = join(import.meta.dirname, "../../plugins/declarations");
  const out = file("declarations-dist");
  await artifact({ directory, out, entries: { actions: ["describe"] } });
  assert.partialDeepStrictEqual(await readJson(join(out, "build.json")), { documentation: { status: "mapped", entry: "README.md" } });
  assert.deepEqual(await readFile(join(out, "README.md")), await readFile(join(directory, "README.md")));
  const program = `const { describe } = await import(process.argv[1]);
console.log(JSON.stringify(await describe({ file: process.argv[2] })));`;
  const output = execFileSync(process.execPath, ["--no-global-search-paths", "--input-type=module", "-e", program,
    pathToFileURL(join(out, "inspect.mjs")).href, manifest], {
    cwd: file("target"), env: { HOME: home, USERPROFILE: home, JR_HOME: home, SystemRoot: process.env.SystemRoot },
    encoding: "utf8", timeout: 45_000, windowsHide: true,
  });
  const result: unknown = JSON.parse(output);
  assert.partialDeepStrictEqual(result, { name: "target", documentation: { status: "available", entry: file("target/README.md") },
    entries: [{ name: "read", kind: "action" }] });
});
