import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { describe, entry } from "../../plugins/declarations/inspect.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { artifact } from "../../plugins/build/artifact.ts";
import { documentMapper } from "../../plugins/build/resources.ts";
import { stageReleases } from "../../plugins/delivery/releases.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { object } from "../../plugins/contracts/model.ts";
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
  const { put, file } = await projectWorkspace(t);
  await mkdir(file("author"), { recursive: true });
  await mkdir(file("consumer"), { recursive: true });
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
  await put("author/run.mjs", 'throw new Error("查询执行了业务"); export default () => null;');
  const feed = "../home/sources/local/reader";
  await put("consumer/jr.yaml", { plugins: { lib: feed + "/jr.yaml" } });
  const env = { ...process.env, JR_INVOKED_AS: "global-jr", JR_HOME: file("home"), HOME: file("home"), USERPROFILE: file("home"),
    XDG_CONFIG_HOME: file("config"), XDG_CACHE_HOME: file("cache"), XDG_DATA_HOME: file("data") };
  function jr(dir: string, ...args: string[]) {
    return execFileSync(process.execPath, [sourceLauncher, ...args], { cwd: file(dir), env, encoding: "utf8", timeout: 45_000 });
  }
  jr("author", "build");
  jr("author", "publish", "dist", feed);
  jr("consumer", "install", "--in", ".");
  await rename(file("author/dist"), file("moved"));
  await rename(file("author"), file("retired"));
  const artifact = file("moved/read.mjs");
  assert(!(await readFile(artifact, "utf8")).includes(JSON.stringify(file("author/jr.yaml"))));
  const independent: unknown = JSON.parse(jr("consumer", "show", "read", "--artifact", artifact));
  assert(object(independent));
  const page = (entry: string, section: string) => ({ status: "available", entry, link: entry + "#" + section });
  assert.deepEqual(independent.documentation, page(file("moved/docs/start.md"), "首页"));
  assert.deepEqual(independent.docs, page(file("moved/guide.md"), "命令"));
  assert.partialDeepStrictEqual(await queryEntries({ name: "read", artifact, path: "o" }),
    { docs: page(file("moved/guide.md"), "打开") });
  // 同字节长度的替换保留有效偏移，不能因为尾标格式损坏而误通过。
  const wrong = (await readFile(artifact, "utf8")).replace('"fragment":"首页"', '"fragment":"错节"');
  const tampered = await put("moved/wrong.mjs", wrong);
  await assert.rejects(queryEntries({ name: "read", artifact: tampered }), /文档章节与 docs 不符/);
  const installed: unknown = JSON.parse(jr("consumer", "deps", "lib", "--in", "."));
  assert(object(installed) && typeof installed.directory === "string");
  const expected = join(installed.directory, "docs/start.md");
  assert.deepEqual(installed.documentation, page(expected, "首页"));
  assert.equal(await readFile(expected, "utf8"), "# Offline guide\n");
  const manifest = join(installed.directory, "jr.yaml");
  assert.deepEqual((await describe({ file: manifest })).documentation, installed.documentation);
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
  const original = await readFile(manifest, "utf8");
  for (const change of [{ version: "2.0.0" }, { name: "other" }]) {
    await writeFile(manifest, JSON.stringify({ ...JSON.parse(original), ...change }));
    await assert.rejects(describe({ file: manifest }), /名称或版本与发行锁不一致/);
    await assert.rejects(entry(action), /名称或版本与发行锁不一致/);
    await assert.rejects(queryEntries({ name: "load", kind: "action" }, manifest), /名称或版本与发行锁不一致/);
  }
  const changedAction = JSON.parse(original);
  changedAction.exports.actions.load.version = "1.0.0";
  await writeFile(manifest, JSON.stringify(changedAction));
  await assert.rejects(entry(action), /版本与发行锁不一致/);
  const plugin = JSON.parse(original);
  plugin.documentation = { status: "unavailable" };
  await writeFile(manifest, JSON.stringify(plugin));
  await assert.rejects(describe({ file: manifest }), /文档描述与发行锁不一致/);
  const redirected = JSON.parse(original);
  redirected.exports.actions.load.documentation.entry = "docs/start.md";
  await writeFile(manifest, JSON.stringify(redirected));
  await assert.rejects(entry(action), /文档描述与发行锁不一致/);
  const forged = JSON.parse(original);
  forged.exports.cli.read.docs = "./read.md#伪造";
  await writeFile(manifest, JSON.stringify(forged));
  await assert.rejects(queryEntries({ name: "read" }, manifest), /文档描述与发行锁不一致/);
});

test("资源数组随构建定位 README；动态生成器仅在构建执行，查询保持未知", async t => {
  const { put, file } = await projectWorkspace(t);
  await put("array/jr.yaml", { name: "array", resources: ["./README.md"], exports: { cli: { read: { call: "./run.mjs" } } } });
  await put("array/README.md", "# Array\n");
  await put("array/run.mjs", 'throw new Error("业务模块被加载"); export default () => null;');
  await artifact({ directory: file("array"), out: file("array-dist") });
  const arrayResult = await queryEntries({ name: "read", artifact: file("array-dist/read.mjs") });
  assert.partialDeepStrictEqual(arrayResult, { documentation: { status: "available", entry: file("array-dist/README.md") } });
  await put("dynamic/jr.yaml", { name: "dynamic", resources: { call: "./generate.mjs" }, exports: { cli: { read: { call: "./run.mjs" } } } });
  await put("dynamic/README.md", "# Source\n");
  await put("dynamic/run.mjs", 'throw new Error("业务模块被加载"); export default () => null;');
  await put("dynamic/generate.mjs", `import { appendFileSync } from "node:fs"; import { join } from "node:path";
    export default ({root}) => { appendFileSync(join(root, "calls"), "x"); return {"docs/start.md": {content: "# Generated"}}; };`);
  await artifact({ directory: file("dynamic"), out: file("dynamic-dist") });
  assert.equal(await readFile(file("dynamic/calls"), "utf8"), "x");
  assert.partialDeepStrictEqual(await describe({ file: file("dynamic/jr.yaml") }),
    { documentation: { status: "available", entry: file("dynamic/README.md") } });
  const generated = await queryEntries({ name: "read", artifact: file("dynamic-dist/read.mjs") });
  assert.partialDeepStrictEqual(generated, { documentation: { status: "unknown" } });
  assert.equal(await readFile(file("dynamic/calls"), "utf8"), "x");
  await put("dynamic-mapped/jr.yaml", { name: "dynamic-mapped", resources: { call: "./generate.mjs" }, exports: { cli: { read: { call: "./run.mjs" } } } });
  await put("dynamic-mapped/README.md", "# Mapped\n");
  await put("dynamic-mapped/run.mjs", 'throw new Error("业务模块被加载"); export default () => null;');
  await put("dynamic-mapped/generate.mjs", `import { appendFileSync } from "node:fs"; import { join } from "node:path";
    export default ({root}) => { appendFileSync(join(root, "calls"), "y"); return {"docs/start.md": "./README.md"}; };`);
  await artifact({ directory: file("dynamic-mapped"), out: file("mapped-dynamic-dist") });
  const mapped = await queryEntries({ name: "read", artifact: file("mapped-dynamic-dist/read.mjs") });
  assert.partialDeepStrictEqual(mapped, { documentation: { status: "available", entry: file("mapped-dynamic-dist/docs/start.md") } });
  assert.equal(await readFile(file("dynamic-mapped/calls"), "utf8"), "y");
});

test("独立构建的 Declarations 可在空目录运行查询动作", async t => {
  const { put, file } = await projectWorkspace(t);
  const manifest = await put("target/jr.yaml", { name: "target", exports: { actions: { read: "./run.mjs" } } });
  await put("target/README.md", "# Target\n");
  await put("target/run.mjs", 'throw new Error("业务模块被加载"); export default () => null;');
  await artifact({ directory: join(process.cwd(), "plugins/declarations"), out: file("declarations-dist") });
  const program = `const m = await import(process.argv[1]); const v = await m.describe({file: process.argv[2]}); console.log(JSON.stringify(v));`;
  const { pathToFileURL } = await import("node:url");
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", program,
    pathToFileURL(file("declarations-dist/inspect.mjs")).href, manifest], {
    cwd: file("target"), env: { PATH: process.env.PATH, HOME: file("empty-home"), JR_HOME: file("empty-home") },
    encoding: "utf8", timeout: 45_000,
  });
  const result: unknown = JSON.parse(output);
  assert.partialDeepStrictEqual(result, { name: "target", documentation: { status: "available", entry: file("target/README.md") },
    entries: [{ name: "read", kind: "action" }] });
});
