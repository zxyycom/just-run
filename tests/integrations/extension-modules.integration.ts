// 只选公开模块；整包里由 JR 动作顺带生成的文件不能成为 Node 入口的隐含前提。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { artifact } from "@just-run/build/artifact";
import { withPnpm } from "../../plugins/pnpm/pnpm.ts";

const [, , build] = process.argv;
assert(build, "请传入同版 JR 构建目录，以使用随版 Settings");
const store = process.env.pnpm_config_store_dir, cache = process.env.pnpm_config_cache_dir;
assert(store && cache, "请通过 pnpm_config_store_dir 和 pnpm_config_cache_dir 指定预热的离线存储和元数据缓存");
await using app = await mkdtempDisposable(join(tmpdir(), "jr-modules-"));
const home = app.path;
process.env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
  JR_HOME: join(home, "jr"), TMPDIR: home, TEMP: home, TMP: home, COREPACK_ENABLE_NETWORK: "0",
  pnpm_config_store_dir: resolve(store), pnpm_config_cache_dir: resolve(cache), pnpm_config_offline: "true",
};
// 为 Object Store 的两个裁剪包分别命名，确保一个入口不会借用另一个的导出。
const entries = [
  { plugin: "magpie", name: "native", member: "default" },
  { plugin: "system-monitor", name: "live", member: "monitorBinding" },
  { plugin: "object-store", name: "access.mjs", member: "createObjectStore" },
  { plugin: "object-store", name: "defaults.mjs", member: "openObjectStore", alias: "store-defaults" },
];
const dependencies: Record<string, string> = {};
for (const { plugin, name, alias = "@just-run/" + plugin } of entries) {
  const directory = resolve(import.meta.dirname, "../../plugins/extensions", plugin);
  const archive = name + ".tgz";
  await artifact({ target: "pack", directory, out: join(home, archive), entries: { modules: ["./" + name] } });
  dependencies[alias] = "file:./" + archive;
}
await writeFile(join(home, "package.json"), JSON.stringify({ name: "consumer", private: true, dependencies }));
await withPnpm({ directory: home, operation: "install" }, async () => {}, resolve(build));
for (const { plugin, name, member, alias = "@just-run/" + plugin } of entries) {
  const installed = join(home, "node_modules", alias);
  await assert.rejects(readFile(join(installed, "jr.yaml")), { code: "ENOENT" });
  const pkg = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.exports), ["./" + name]);
  execFileSync(process.execPath, ["--no-global-search-paths", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    const [, id, member] = process.argv;
    assert.equal(typeof (await import(id))[member], "function", id);
  `, alias + "/" + name, member], { cwd: home, windowsHide: true, timeout: 15_000 });
}
console.log("单选的四个 Node 入口均能脱离 JR 动作导入。");
