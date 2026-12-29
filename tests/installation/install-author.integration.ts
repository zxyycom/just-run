// node tests/installation/install-author.integration.ts；使用 PATH 中的 Bun 和独立的本机目录。
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stringify } from "yaml";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr author-"));
const home = join(temp.path, "home");
const author = join(temp.path, "stamp");
const link = join(home, "bin", process.platform === "win32" ? "stamp.cmd" : "stamp");
const lock = () => readFile(join(home, "jr.lock"), "utf8");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: "global-jr", JR_HOME: home,
  HOME: temp.path, USERPROFILE: temp.path, TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path,
};
function jr(cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, [cli, ...args], {
    cwd, env, timeout: 45_000, encoding: "utf8", windowsHide: true, stdio: "pipe",
  }).trim();
}
const project = {
  name: "stamp", version: "1.0.0", description: "输出版本",
  commands: { install: "./missing.yaml", build: "./missing.yaml", publish: "./missing.yaml" },
  plugins: { pack: { module: "./missing.yaml", dev: true } }, exports: { cli: { stamp: "./main.ts" } },
};
const manifest = join(author, "jr.yaml");
await mkdir(author);
await mkdir(home);
await writeFile(manifest, JSON.stringify(project));
await writeFile(join(author, "main.ts"), [
  'import { writeFileSync } from "node:fs";',
  'import version from "./version.ts";',
  'writeFileSync(process.env.JR_HOME + "/executed", "yes");',
  "console.log(version);",
].join("\n"));
const code = join(author, "version.ts");
await writeFile(code, "export default 1;");
const original = (await readdir(author)).sort();
assert.throws(() => jr(temp.path, "install", "stamp"), { status: 1, stderr: /未找到发行清单/ });
assert.throws(() => jr(author, "install", ".", "--source", "local"), { status: 1, stderr: /--source/ });
assert.throws(() => jr(author, "install", "./jr.yaml"), { status: 1, stderr: /artifacts/ });
// 反斜杠在 YAML 普通标量中不用转义，写入缓存 JSON 时才超过 1 MiB。失败不能占用该版。
await writeFile(manifest, stringify({ ...project, extra: "x" + "\\".repeat(530_000) }));
assert.throws(() => jr(author, "install", "."), { status: 1, stderr: /安装清单.*jr\.yaml.*1 MiB/ });
await writeFile(manifest, JSON.stringify(project));
jr(author, "install", ".");
assert(!existsSync(join(home, "jr.lock")));
assert.throws(() => jr(temp.path, "stamp"), { status: 1, stdout: "", stderr: /找不到公开命令.*stamp/ });
jr(author, "use", ".");
const first = await lock();
assert(!existsSync(join(home, "executed")));
assert(!existsSync(link));
assert(!existsSync(join(home, "sources")));
assert.deepEqual((await readdir(author)).sort(), original);
assert.equal(jr(temp.path, "stamp"), "1");
jr(temp.path, "link", "stamp");
const launcher = await readFile(link, "utf8");
assert.equal(await lock(), first);

await writeFile(code, "export default 2;");
assert.throws(() => jr(author, "install", "."), { status: 1, stderr: /同版.*更换版本/ });
assert.equal(await lock(), first);
assert.equal(jr(temp.path, "stamp"), "1");
project.version = "2.0.0";
await writeFile(manifest, JSON.stringify(project));
jr(author, "install", ".");
assert.equal(jr(temp.path, "stamp"), "1");
jr(author, "use", ".");
assert.partialDeepStrictEqual(JSON.parse(await lock()), { plugins: { stamp: { version: "2.0.0" } } });
assert.notEqual(await readFile(link, "utf8"), launcher);
await writeFile(manifest, JSON.stringify({ ...project, version: "1.0.0" }));
assert.throws(() => jr(author, "install", "."), { status: 1, stderr: /同版.*更换版本/ });
await rename(author, join(temp.path, "other"));
assert.throws(() => jr(temp.path, "use", "./other"), { status: 1, stderr: /其他来源/ });
await rename(join(home, "cache"), join(temp.path, "old-cache"));
jr(temp.path, "install");
assert.equal(jr(temp.path, "stamp"), "2");
console.log("显式目录内置构建、同版保护、链接重装、升级、拒绝换源与离线恢复通过。");
