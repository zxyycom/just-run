// node workflows/install-author.ts；使用 PATH 中的 Bun 和独立的本机目录。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr author-"));
const home = join(temp.path, "home");
const author = join(temp.path, "stamp");
const cli = join(import.meta.dirname, "../src/cli.ts");
const link = join(home, "bin", process.platform === "win32" ? "stamp.cmd" : "stamp");
const lock = () => readFile(join(home, "jr.lock"), "utf8");
function jr(cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, [cli, ...args], {
    cwd, env: { ...process.env, JR_HOME: home }, encoding: "utf8", windowsHide: true, stdio: "pipe",
  }).trim();
}
const project = {
  name: "stamp", version: "1.0.0", description: "输出版本",
  commands: { install: "./missing.yaml", build: "./missing.yaml", publish: "./missing.yaml" },
  devPlugins: { pack: "./missing.yaml" }, exports: { cli: { stamp: "./main.ts" } },
};
const manifest = join(author, "jr.yaml");
await mkdir(author);
await mkdir(home);
await writeFile(join(home, "jr.yaml"), JSON.stringify(project));
await writeFile(join(home, "jr.lock"), '{"plugins":{}}');
assert.throws(() => jr(home, "install", "."), { status: 1, stderr: /JR_HOME.*项目锁/ });
assert.equal(await lock(), '{"plugins":{}}');
await writeFile(manifest, JSON.stringify(project));
await writeFile(join(author, "main.ts"), [
  'import { writeFileSync } from "node:fs";',
  'import version from "./version.ts";',
  'writeFileSync(process.env.JR_HOME + "/executed", "yes");',
  "console.log(version);",
].join("\n"));
const code = join(author, "version.ts");
await writeFile(code, "export default 1;");
const original = await readdir(author);
assert.throws(() => jr(temp.path, "install", "stamp"), { status: 1, stderr: /未找到发行清单/ });
assert.throws(() => jr(author, "install", ".", "--source", "local"), { status: 1, stderr: /--source/ });
assert.throws(() => jr(author, "install", "./jr.yaml"), { status: 1, stderr: /artifacts/ });
jr(author, "install", ".");
const first = await lock();
assert(!existsSync(join(home, "executed")));
assert(!existsSync(link));
assert(!existsSync(join(home, "sources")));
assert.deepEqual(await readdir(author), original);
assert.equal(jr(temp.path, "stamp"), "1");
jr(temp.path, "install", "./stamp", "--link");
jr(temp.path, "install", author, "--link");
const launcher = await readFile(link, "utf8");
assert.equal(await lock(), first);

await writeFile(code, "export default 2;");
assert.throws(() => jr(author, "install", "."), { status: 1, stderr: /同版.*更换版本/ });
assert.equal(await lock(), first);
assert.equal(jr(temp.path, "stamp"), "1");
project.version = "2.0.0";
await writeFile(manifest, JSON.stringify(project));
jr(temp.path, "update", "--global", "stamp");
assert.equal(jr(temp.path, "stamp"), "1");
jr(author, "install", ".");
assert.equal(JSON.parse(await lock()).plugins.stamp.version, "2.0.0");
assert.notEqual(await readFile(link, "utf8"), launcher);
await writeFile(manifest, JSON.stringify({ ...project, version: "1.0.0" }));
assert.throws(() => jr(author, "install", "."), { status: 1, stderr: /同版.*更换版本/ });
await rename(author, join(temp.path, "other"));
assert.throws(() => jr(temp.path, "install", "./other"), { status: 1, stderr: /其他来源/ });
await rename(join(home, "cache"), join(temp.path, "old-cache"));
jr(temp.path, "update", "--global");
assert.equal(jr(temp.path, "stamp"), "2");
console.log("显式目录内置构建、同版保护、链接重装、升级、拒绝换源与离线恢复通过。");
