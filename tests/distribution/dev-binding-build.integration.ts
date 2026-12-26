// node tests/distribution/dev-binding-build.integration.ts：临时项目与本地合成依赖。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifact } from "../../plugins/build/artifact.ts";
import { publishFeed } from "../../plugins/build/release.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { object } from "../../plugins/contracts/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-dev-build-"));
const at = (...p: string[]) => join(lab.path, ...p);
const project = at("project");
const manifestPath = join(project, "jr.yaml");
async function unpack(file: string) {
  const folder = at(file + "-unpacked");
  await mkdir(folder);
  execFileSync("tar", ["-xzf", at(file), "-C", folder]);
  return readAll(join(folder, "package", "jr.yaml"));
}
await mkdir(project);
const manifest = `name: dev-fixture
version: 1.0.0
description: fixture
plugins:
  tool: {module: ./tool.mjs, dev: true}
  missing: {release: absent, dev: true}
  normal: {module: ./plain.mjs, dev: false}
exports:
  cli: {run: ./run.yaml, plain: ./plain.mjs}
`;
await writeFile(manifestPath, manifest);
await writeFile(join(project, "package.json"), JSON.stringify({ name: "dev-fixture", version: "1.0.0", type: "module", files: ["jr.yaml", "tool.mjs", "run.yaml", "plain.mjs"] }));
await writeFile(join(project, "tool.mjs"), 'export default () => "selected";');
await writeFile(join(project, "run.yaml"), 'run: {$tool: {}}');
await writeFile(join(project, "plain.mjs"), 'export default () => "plain";');
const entries = { cli: ["run"] };
await assert.rejects(artifact({ directory: project, entries, bindings: { normal: "omit" } }), /normal.*开发绑定|normal.*可选/);
await assert.rejects(artifact({ directory: project, entries, bindings: { missing: "include" } }), /absent.*未安装/);
await assert.rejects(artifact({ directory: project, out: at("rejected"), entries }), /tool.*bindings\.tool.*include/);
const built = await artifact({ directory: project, out: at("built"), entries, bindings: { tool: "include" } });
assert.equal(built.target, "build");
assert.equal(execFileSync(process.execPath, [at("built", "run.mjs")], { encoding: "utf8" }).trim(), '"selected"');
await artifact({ directory: project, out: at("plain"), entries: { cli: ["plain"] } });
await publishFeed({ directory: project, dir: at("plain"), feed: at("feed") });
const published = await readDocument(at("feed", "jr.yaml"));
assert(object(published));
assert.equal(published.plugins, undefined);
await assert.rejects(artifact({ target: "pack", directory: project, out: at("bad-entries.tgz"), entries }), /tool.*bindings\.tool.*include/);
await assert.rejects(artifact({ target: "pack", directory: project, out: at("bad.tgz") }), /tool.*bindings\.tool.*include/);
await artifact({ target: "pack", directory: project, out: at("selected.tgz"), bindings: { tool: "include" } });
const delivered = await unpack("selected.tgz");
assert.deepEqual({ ...delivered.plugins }, { tool: { module: "./tool.mjs" }, normal: { module: "./plain.mjs" } });
const runPacked = (cwd: string) => execFileSync(process.execPath, [cli, "run", "run.yaml"], {
  cwd, env: { ...process.env, JR_INVOKED_AS: "global-jr", JR_HOME: at("home") }, encoding: "utf8",
});
assert.deepEqual(JSON.parse(runPacked(at("selected.tgz-unpacked", "package"))), [{ id: "default", result: "selected" }]);
await artifact({ target: "pack", directory: project, out: at("plain.tgz"), entries: { cli: ["plain"] }, bindings: { tool: "omit" } });
assert.deepEqual(Object.keys((await unpack("plain.tgz")).plugins), []);
assert.equal(await readFile(manifestPath, "utf8"), manifest);
console.log("dev binding build and pack: ok");

// 相邻项目的选源和直接 Node 包的运行依赖约束分别核对。
const child = join(project, "child");
await mkdir(child);
await writeFile(join(child, "jr.yaml"), 'name: child\ndefaultAction: answer\nexports: {actions: {answer: ./answer.mjs}}\n');
await writeFile(join(child, "answer.mjs"), 'export default () => "child";');
const siblingManifest = `name: dev-fixture
version: 1.0.0
description: fixture
plugins: {child: {module: ./child/jr.yaml, dev: true}}
exports: {cli: {run: ./run.yaml}}
`;
await writeFile(manifestPath, siblingManifest);
await writeFile(join(project, "run.yaml"), 'run: {$child: {}}');
await assert.rejects(artifact({ directory: project, out: at("child-rejected") }), /child.*bindings\.child.*include/);
await artifact({ directory: project, out: at("child-build"), bindings: { child: "include" } });
assert.equal(execFileSync(process.execPath, [at("child-build", "run.mjs")], { encoding: "utf8" }).trim(), '"child"');
await assert.rejects(artifact({ target: "pack", directory: project, out: at("unknown.tgz"), bindings: { unknown: "include" } }), /unknown/);
await writeFile(join(project, "package.json"), JSON.stringify({ name: "dev-fixture", version: "1.0.0", files: ["jr.yaml", "run.yaml", "child"] }));
await artifact({ target: "pack", directory: project, out: at("child.tgz"), bindings: { child: "include" } });
assert.equal((await unpack("child.tgz")).refs.child, "./child/jr.yaml");
const nodeModule = join(project, "node_modules", "fixture-tool");
await mkdir(nodeModule, { recursive: true });
await writeFile(join(nodeModule, "package.json"), JSON.stringify({ name: "fixture-tool", version: "1.0.0" }));
await writeFile(join(nodeModule, "jr.yaml"), 'name: fixture-tool\nexports: {actions: {answer: ./answer.mjs}}\n');
await writeFile(join(nodeModule, "answer.mjs"), 'export default () => "node";');
await writeFile(manifestPath, 'name: dev-fixture\nplugins: {tool: {package: fixture-tool, dev: true}}\nexports: {cli: {plain: ./plain.mjs}}\n');
await assert.rejects(artifact({ target: "pack", directory: project, out: at("node-bad.tgz"), bindings: { tool: "include" } }), /未声明直接依赖.*fixture-tool|声明运行依赖.*fixture-tool/);
await writeFile(join(project, "package.json"), JSON.stringify({ name: "dev-fixture", version: "1.0.0", files: ["jr.yaml", "plain.mjs"], dependencies: { "fixture-tool": "1.0.0" } }));
await artifact({ target: "pack", directory: project, out: at("node-selected.tgz"), bindings: { tool: "include" } });
assert.deepEqual((await unpack("node-selected.tgz")).plugins.tool, { package: "fixture-tool" });
await rename(nodeModule, nodeModule + "-unavailable");
await assert.rejects(artifact({ target: "pack", directory: project, out: at("node-uninstalled.tgz"), bindings: { tool: "include" } }), /fixture-tool|未安装|找不到/);
// 未安装时默认排除不选源；命令挂载仍须指出真实的选择冲突，而不是安装错误。
const nodeManifest = await readFile(manifestPath, "utf8");
await artifact({ target: "pack", directory: project, out: at("node-omitted.tgz") });
assert.deepEqual(Object.keys((await unpack("node-omitted.tgz")).plugins), []);
await writeFile(manifestPath, nodeManifest.replace("./plain.mjs", '"tool#cli/plain"'));
for (const target of ["build", "pack"]) {
  await assert.rejects(artifact({ target, directory: project, out: at("mount-" + target) }), /bindings\.tool.*include/);
}
console.log("dev project and node package selection: ok");
