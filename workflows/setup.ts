// node workflows/setup.ts；只接触临时目录的 shell 配置。
import assert from "node:assert/strict";
import { appendFile, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "../src/setup.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr path-"));
process.env.JR_HOME = join(temp.path, "tools and docs");
const profile = join(temp.path, "profile");
const previous = "# 用户原配置\r\nexport GREETING=hello";
const later = "export THEME=dark\n";
await writeFile(profile, previous);
const apply = { profile, apply: true };
const remove = { profile, remove: true };
const read = () => readFile(profile, "utf8");

assert.equal((await setup({ profile })).status, "available");
assert.equal(await read(), previous);
await setup(apply);
const linked = await read();
assert.match(linked, /tools and docs\/bin'/);
await setup(apply);
assert.equal(await read(), linked);
await appendFile(profile, later);
await setup(remove);
assert.equal(await read(), previous + "\n" + later);
assert.equal((await setup(remove)).status, "unmanaged");
assert.equal(await read(), previous + "\n" + later);
await writeFile(profile, previous);
await setup(apply);
await setup(remove);
assert.equal(await read(), previous);
const edited = linked.replace("tools and docs", "my other tools");
await writeFile(profile, edited);
for (const input of [apply, remove]) {
  await assert.rejects(setup(input), /已有不同/);
  assert.equal(await read(), edited);
}
console.log("预览无写入，重复初始化与撤销保留前后用户配置。");
