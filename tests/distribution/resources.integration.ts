// node tests/distribution/resources.integration.ts；只在临时目录构建、发布、安装和修复。
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { authorCommand, buildAuthor } from "../../plugins/build/author.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { manageDependencies } from "../../plugins/install/install.ts";
import { selectDependency } from "../../plugins/sources/source.ts";
import { release } from "../../plugins/sources/release.ts";
import { object } from "../../plugins/contracts/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr resources-"));
const at = (...parts: string[]) => join(lab.path, ...parts);
process.env.JR_HOME = at("home");
const root = at("source", "tool");
const file = join(root, "jr.yaml");
const out = at("out");
const feed = at("feed");
const read = (dir: string, name: string) => readFile(join(dir, name), "utf8");
const write = (name: string, data: string | Buffer) => writeFile(join(root, name), data);
const project = { name: "stamp", description: "资源示例", version: "1.0.0", exports: { actions: { stamp: "./stamp.mjs" } } };
const declare = (resources: unknown) => write("jr.yaml", JSON.stringify({ ...project, resources }));
const build = () => authorCommand(file, "build", [out]);
const publish = () => authorCommand(file, "publish", [out, feed]);
async function documentation() {
  const record = await readDocument(join(out, "build.json"));
  assert(object(record));
  return record.documentation;
}
const bytes = Buffer.from([0, 255, 128, 13, 10]);
const usage = "docs/sample files/usage.md";
const guide = "[使用说明](" + usage + ")";
const mapping = "intro.md: ./README.md\nimages/icon.bin: ./icon.bin\n";
await mkdir(join(root, "docs/sample files"), { recursive: true });
await write("stamp.mjs", "export default x => x;");
await write("README.md", guide);
await write(usage, "本版用法");
await write("icon.bin", bytes);
await write("resources.yaml", mapping);

// 列表里的 YAML 原样交付。目录安装走内置构建，仍应保留相对路径。
await declare(["./README.md", "./docs/", "./resources.yaml"]);
const installed = await manageDependencies("install", { target: root }, { buildAuthor });
assert("manifests" in installed);
const folder = dirname(installed.manifests[0]);
assert.equal(await read(folder, "README.md"), guide);
assert.partialDeepStrictEqual(await readDocument(join(folder, "jr.yaml")), {
  documentation: { status: "mapped", entry: "README.md" },
});
assert.equal(await read(folder, usage), "本版用法");
assert.equal(await read(folder, "resources.yaml"), mapping);
await declare("./resources.yaml");
await build();
assert.equal(await read(out, "intro.md"), guide);
assert.deepEqual(await documentation(), { status: "mapped", entry: "intro.md" });
assert.deepEqual(await readFile(join(out, "images/icon.bin")), bytes);
assert(!existsSync(join(out, "resources.yaml")));
await write("resources.json", JSON.stringify({ "docs/help.md": "./" + usage }));
await declare("./resources.json");
await build();
assert.equal(await read(out, "docs/help.md"), "本版用法");
assert.deepEqual(await documentation(), { status: "unavailable" });

// 先放入一项能覆盖旧文件的资源，确认发现后续错误时没有提前写入。
const report = await read(out, "build.json");
const originalModule = await readFile(join(out, "stamp.mjs"));
// 即使文件本身在制品中，命令入口也不能冒充已声明的阅读资源。
await writeFile(join(out, "build.json"), JSON.stringify({ ...JSON.parse(report), documentation: { status: "mapped", entry: "stamp.mjs" } }));
await assert.rejects(publish(), /文档入口.*资源清单/);
assert(!existsSync(feed));
await writeFile(join(out, "build.json"), report);
for (const name of ["build.json", "stamp.mjs", "../escape"]) {
  await write("resources.json", JSON.stringify({ "docs/help.md": "./README.md", [name]: "./icon.bin" }));
  await assert.rejects(build(), /制品路径/, name);
  assert.equal(await read(out, "docs/help.md"), "本版用法");
}
assert.equal(await read(out, "build.json"), report);
assert.deepEqual(await readFile(join(out, "stamp.mjs")), originalModule);
assert(!existsSync(at("escape")));
await writeFile(at("outside"), "项目外文件");
await write("resources.json", JSON.stringify({ "readme.md": "../../outside" }));
await assert.rejects(build(), /项目内/);
const link = join(root, "linked");
await symlink(out, link, process.platform === "win32" ? "junction" : "dir");
await declare(["./linked/docs/help.md"]);
await assert.rejects(build(), /普通目录/);
assert.equal(await read(out, "build.json"), report);

// 项目内的输出路径也可能经目录链接指向项目外。
await declare(["./README.md"]);
await assert.rejects(authorCommand(file, "build", [join(link, "redirected")]), /普通目录/);
assert(!existsSync(join(out, "redirected")));

// 入口已被目录占用时，构建不能先替换同批次的已有资源。
const blocked = at("blocked");
await mkdir(join(blocked, "stamp.mjs"), { recursive: true });
await writeFile(join(blocked, "README.md"), "旧版说明");
await assert.rejects(authorCommand(file, "build", [blocked]), /普通文件/);
assert.equal(await read(blocked, "README.md"), "旧版说明");

// 动作返回明确的源路径时，采用本次的实际目标。
await write("locate.mjs", 'export default () => ({"guide/start.md": "./README.md"});');
await declare({ call: "./locate.mjs" });
await authorCommand(file, "build", [at("located")]);
assert.partialDeepStrictEqual(await readDocument(at("located", "build.json")), {
  documentation: { status: "mapped", entry: "guide/start.md" },
});

// 共享模块在项目外，动作得到的是声明项目根目录。自定义请求与直接构建使用同一插件。
const module = at("prepare.mts");
await writeFile(module, [
  'import { writeFile } from "node:fs/promises";',
  'import { join } from "node:path";',
  'export async function prepare({ root, version }: { root: string; version: string }) {',
  '  await writeFile(join(root, "prepared"), version, { flag: "wx" });',
  '  return { "README.md": { content: version }, "docs/icon.bin": join(root, "icon.bin"),',
  '    "guide.md": "./docs/sample files/usage.md", "copy.md": "./docs/sample files/usage.md" };',
  '}',
].join("\n"));
await write("build.yaml", "run: {$pack: {invocation: {$input: {}}}}");
const resources = { call: "../../prepare.mts#prepare" };
const custom = { docs: { data: "../ignore" }, documentation: ["private-field", false] };
const docs = "./" + usage + "#本版用法";
const mapped = { docs, documentation: { status: "mapped", entry: "guide.md" } };
const missing = { docs: "./README.md", documentation: { status: "unavailable" } };
await write("jr.yaml", JSON.stringify({
  ...project, resources, commands: { build: "./build.yaml" },
  exports: { custom, actions: {
    stamp: { module: "./stamp.mjs", docs, custom },
    another: { module: "./stamp.mjs", docs: missing.docs },
  } },
  plugins: { pack: { module: join(import.meta.dirname, "../../plugins/build/index.ts") + "#pack", slots: ["/invocation"], dev: true } },
}));
await build();
assert.equal(await read(root, "prepared"), project.version);
assert.deepEqual(await documentation(), { status: "unknown" });
const entries = { exports: { custom, actions: { stamp: { ...mapped, custom }, another: missing } } };
assert.partialDeepStrictEqual(await readDocument(join(out, "build.json")), entries);
// 受信作者目录的内置构建也执行一次。用独立缓存，避免干扰后面的发行版损坏检查。
await unlink(join(root, "prepared"));
process.env.JR_HOME = at("author-home");
const author = await manageDependencies("install", { target: root }, { buildAuthor });
assert("manifests" in author);
assert.equal(await read(dirname(author.manifests[0]), "README.md"), project.version);
process.env.JR_HOME = at("offline-home");
await rename(module, at("retired.mts"));
await rename(join(root, "icon.bin"), at("retired.bin"));
const icon = "docs/icon.bin";
await writeFile(join(out, icon), "损坏");
await assert.rejects(publish(), /icon\.bin.*摘要/);
assert(!existsSync(join(feed, project.version)));
assert(!existsSync(join(feed, "jr.yaml")));
await writeFile(join(out, icon), bytes);
await publish();
await rename(root, at("retired"));
await rename(feed, at("offline"));
const source = "./offline/jr.yaml";
const app = at("jr.yaml");
const lock = at("jr.lock");
await writeFile(app, JSON.stringify({ plugins: { stamp: source } }));
const pin = await release(app, source);
assert(pin);
assert.deepEqual(Object.keys(pin.artifacts).sort(), ["README.md", "copy.md", icon, "guide.md", "stamp.mjs"]);
assert.partialDeepStrictEqual(await readDocument(at("offline", "jr.yaml")), entries);
assert.equal(pin.artifacts[icon].sha256, hash("sha256", bytes));
const snapshot = at("offline", project.version, "jr.yaml");
const raw = await readDocument(snapshot);
assert.partialDeepStrictEqual(raw, entries);
assert(object(raw) && !("resources" in raw) && object(raw.artifacts) && object(raw.artifacts.default));
const artifacts = raw.artifacts.default;
assert(object(artifacts[icon]));
await writeFile(snapshot, JSON.stringify({ ...raw, artifacts: { default: { ...artifacts, "../escape": artifacts[icon] } } }));
await assert.rejects(manageDependencies("install", {}, app), /制品路径/);
assert(!existsSync(lock));
// 即使外来清单里混入构建声明，安装也只读 artifacts，不能尝试加载缺失的模块。
await writeFile(snapshot, JSON.stringify({ ...raw, resources }));
const binary = at("offline", project.version, icon);
await writeFile(binary, "损坏");
await assert.rejects(manageDependencies("install", {}, app), /icon\.bin.*摘要/);
assert(!existsSync(lock));
await writeFile(binary, bytes);
await manageDependencies("install", {}, app);
const pinned = await readFile(lock, "utf8");
await rename(at("offline"), at("unavailable"));
const selected = () => selectDependency(app, "stamp", source);
const dir = dirname((await selected()).file);
assert.partialDeepStrictEqual(await readDocument(join(dir, "jr.yaml")), entries);
assert.equal(await read(dir, "README.md"), project.version);
await unlink(join(dir, icon));
await assert.rejects(selected(), /icon\.bin.*缺失/);
await unlink(join(dir, "guide.md"));
await manageDependencies("install", { frozenLockfile: true }, app);
assert.equal(await readFile(lock, "utf8"), pinned);
assert.equal(dirname((await selected()).file), dir);
assert.deepEqual(await readFile(join(dir, icon)), bytes);
assert.equal(await read(dir, "guide.md"), "本版用法");
assert.partialDeepStrictEqual(await readDocument(join(dir, "jr.yaml")), entries);
console.log("资源路径与映射、共享构建动作、离线安装、制品校验、路径保护和按锁修复通过。");
