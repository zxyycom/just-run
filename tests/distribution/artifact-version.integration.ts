import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { artifact, parseArtifact } from "@just-run/distribution";
import { packPlugin } from "../../plugins/build/package.ts";
import { withVersion } from "../../plugins/build/version.ts";
import { readDescription } from "../../plugins/declarations/artifact.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { readDocument } from "../../plugins/dsl/document.ts";
import { object } from "../../plugins/contracts/model.ts";
import { digest } from "../../plugins/contracts/json.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr-version-test-"));

async function unpack(archive: string, name: string) {
  const directory = join(temp.path, name);
  await mkdir(directory);
  execFileSync("tar", ["-xzf", archive, "-C", directory]);
  const root = join(directory, "package");
  const pkg = await readDocument(join(root, "package.json"));
  assert(object(pkg));
  const definition = await readAll(join(root, "jr.yaml"));
  const resource = await readFile(join(root, "version.txt"), "utf8");
  return { root, pkg, definition, resource };
}

const project = join(temp.path, "project"), dependency = join(temp.path, "settings");
await mkdir(join(project, "node_modules"), { recursive: true });
await mkdir(dependency);
await writeFile(join(dependency, "package.json"), JSON.stringify({ name: "fixture-settings", version: "2.3.4", type: "module", main: "index.mjs" }));
await writeFile(join(dependency, "index.mjs"), "export default () => 42;\n");
await symlink(dependency, join(project, "node_modules", "fixture-settings"), process.platform === "win32" ? "junction" : "dir");
const manifest = JSON.stringify({ name: "fixture-version", version: "1.0.0", type: "module", files: ["jr.yaml", "index.mjs", "resources.mjs"], dependencies: { "fixture-settings": "link:../settings" } });
const jr = 'name: fixture-version\nversion: ./package.json#/version\ndescription: fixture\nsettings: {fields: {locale: zh}}\nresources: {call: ./resources.mjs}\nexports: {cli: {check: {call: $answer}}, actions: {answer: ./index.mjs}}\n';
await writeFile(join(project, "package.json"), manifest);
await writeFile(join(project, "jr.yaml"), jr);
await writeFile(join(project, "index.mjs"), 'import answer from "fixture-settings"; export default answer;\n');
await writeFile(join(project, "resources.mjs"), 'export default ({version}) => ({"version.txt": {content: version}});\n');
const original = await readAll(join(project, "jr.yaml"));
const overridden = withVersion(original, "3.2.1");
assert.equal(overridden.settings?.version, "3.2.1");
assert.equal(original.settings?.version, "1.0.0");
assert.equal(overridden.version, "3.2.1");
assert.equal(original.version, "1.0.0");
assert.equal(original.doc.version, "1.0.0");
assert.throws(() => withVersion(original, "latest"), /version.*精确.*版本/);
const out = join(temp.path, "build");
await artifact({ directory: project, out, version: "3.2.1" });
const report = JSON.parse(await readFile(join(out, "build.json"), "utf8"));
assert.equal(report.manifest, digest({ ...original.doc, version: "3.2.1" }));
assert.equal(await readFile(join(out, "version.txt"), "utf8"), "3.2.1");
const description = await readDescription(join(out, "check.mjs"), "check", []);
assert(description);
assert.equal(description.version, "3.2.1");
assert.equal(description.binding?.version, "3.2.1");
assert.equal((await readAll(join(project, "jr.yaml"))).version, "1.0.0");
const packed = await artifact({ target: "pack", directory: project, out: join(temp.path, "packages"), version: "3.2.1", dependencies: { "fixture-settings": "2.3.4" } });
assert(packed.target === "pack");
assert.equal(packed.version, "3.2.1");
assert.match(packed.path, /fixture-version-3\.2\.1\.tgz$/);
const delivered = await unpack(packed.path, "extracted");
assert.equal(delivered.pkg.version, "3.2.1");
assert(object(delivered.pkg.dependencies));
assert.equal(delivered.pkg.dependencies["fixture-settings"], "2.3.4");
assert.equal(delivered.definition.version, "3.2.1");
assert.equal(delivered.resource, "3.2.1");
assert.equal(await readFile(join(project, "package.json"), "utf8"), manifest);
assert.equal(await readFile(join(project, "jr.yaml"), "utf8"), jr);
const bad = join(temp.path, "bad.tgz");
await assert.rejects(artifact({ target: "pack", directory: project, out: bad, dependencies: { "fixture-settings": "2.3.4+other" } }), /安装版本.*不一致/);
await assert.rejects(readFile(bad), { code: "ENOENT" });
await assert.rejects(artifact({ target: "pack", directory: project, out: join(temp.path, "missing.tgz"), dependencies: { missing: "1.0.0" } }), /声明运行依赖/);
assert.throws(() => parseArtifact({ directory: project, version: "^1.0.0" }), /精确版本/);
assert.throws(() => parseArtifact({ directory: project, dependencies: {} }), /build 不支持/);
assert.throws(() => parseArtifact({ target: "bundle", jr: "x", out: "y", version: "1.0.0" }), /bundle 不支持/);
assert.throws(() => parseArtifact({ target: "pack", directory: project, dependencies: { x: "latest" } }), /精确版本/);
assert.throws(() => parseArtifact({ target: "pack", directory: project, dependencies: new Map() }), /dependencies/);

// 直接声明的 JR 版本不会因 package.json 变化而自动更新。制包入口还负责把同一目标交给资源动作。
const direct = jr.replace("./package.json#/version", "0.4.0");
await writeFile(join(project, "jr.yaml"), direct);
const author = await readAll(join(project, "jr.yaml"));
const trial = await packPlugin(author, [join(temp.path, "trial.tgz")], {
  version: "4.0.0-rc.1", dependencies: { "fixture-settings": "2.3.4" }, packages: { "fixture-settings": "inline" },
});
const staged = await unpack(trial.file, "trial");
assert.equal(staged.pkg.version, "4.0.0-rc.1");
assert.equal(staged.definition.version, "4.0.0-rc.1");
assert.equal(staged.resource, "4.0.0-rc.1");
assert.equal(author.version, "0.4.0");
assert.equal(trial.dependencies["fixture-settings"], "inline");
assert(!object(staged.pkg.dependencies) || !Object.hasOwn(staged.pkg.dependencies, "fixture-settings"));
const entry = staged.definition.actions.answer;
assert(typeof entry === "string");
const action = await import(pathToFileURL(join(staged.root, entry)).href);
assert.equal(action.default(), 42);

const optional = manifest.replace('"dependencies":', '"optionalDependencies":');
await writeFile(join(project, "package.json"), optional);
const follow = await artifact({
  target: "pack", directory: project, out: join(temp.path, "follow.tgz"), dependencies: { "fixture-settings": "2.3.4" },
});
const independent = await unpack(follow.path, "follow");
assert(object(independent.pkg.optionalDependencies));
assert.equal(independent.pkg.optionalDependencies["fixture-settings"], "2.3.4");
assert.equal(independent.pkg.version, "1.0.0");
assert.equal(independent.definition.version, "0.4.0");
assert.equal(independent.resource, "0.4.0");
assert.equal(await readFile(join(project, "package.json"), "utf8"), optional);
assert.equal(await readFile(join(project, "jr.yaml"), "utf8"), direct);

await unlink(join(project, "node_modules", "fixture-settings"));
await assert.rejects(artifact({ target: "pack", directory: project, out: bad, dependencies: { "fixture-settings": "2.3.4" } }), /fixture-settings.*未安装/);
await assert.rejects(readFile(bad), { code: "ENOENT" });
