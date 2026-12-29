// 对照完整插件包和单选模块；JR 动作顺带生成的文件不能成为 Node 入口的隐含前提。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { artifact } from "@just-run/build/artifact";
import { readAll } from "@just-run/declarations/manifest";
import magpie from "../../plugins/extensions/magpie/package.json" with { type: "json" };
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
// Magpie 的声明生成使用随版 Settings，不沿仓内联调的源码链接递归解析依赖。
const extensions = resolve(import.meta.dirname, "../../plugins/extensions");
const author = join(home, "magpie-author");
await mkdir(author);
for (const file of ["package.json", ...magpie.files]) {
  await cp(join(extensions, "magpie", file), join(author, file), { recursive: true });
}
await withPnpm({ directory: author, operation: "install" }, async () => {}, resolve(build));
await artifact({ target: "pack", directory: author, out: join(home, "magpie.tgz") });

// 同一插件的裁剪包分别命名，确保一个入口不会借用另一个的导出。
const entries = [
  { plugin: "magpie", name: "native", member: "default", alias: "magpie-native" },
  { plugin: "magpie", name: "status", member: "status", alias: "magpie-status" },
  { plugin: "system-monitor", name: "live", member: "monitorBinding" },
  { plugin: "object-store", name: "access.mjs", member: "createObjectStore" },
  { plugin: "object-store", name: "defaults.mjs", member: "openObjectStore", alias: "store-defaults" },
];
const dependencies: Record<string, string> = { "@just-run/magpie": "file:./magpie.tgz" };
for (const { plugin, name, alias = "@just-run/" + plugin } of entries) {
  const directory = plugin === "magpie" ? author : join(extensions, plugin);
  const archive = name + ".tgz";
  await artifact({ target: "pack", directory, out: join(home, archive), entries: { modules: ["./" + name] } });
  dependencies[alias] = "file:./" + archive;
}
await rename(author, join(home, "retired-author"));
await writeFile(join(home, "package.json"), JSON.stringify({ name: "consumer", private: true, dependencies }));
await withPnpm({ directory: home, operation: "install" }, async () => {}, resolve(build));

function checkModule(id: string, member: string) {
  execFileSync(process.execPath, ["--no-global-search-paths", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    const [, id, member] = process.argv;
    assert.equal(typeof (await import(id))[member], "function", id);
  `, id, member], { cwd: home, windowsHide: true, timeout: 15_000 });
}

const full = await readAll(join(home, "node_modules/@just-run/magpie/jr.yaml"));
assert.ok(Object.hasOwn(full.cli, "jr-magpie"));
assert.ok(Object.hasOwn(full.actions, "native"));
assert.partialDeepStrictEqual(full.actions.status, { readOnly: true, schema: { type: "object", additionalProperties: false } });
for (const { plugin, name, member, alias = "@just-run/" + plugin } of entries) {
  if (plugin === "magpie") checkModule("@just-run/magpie/" + name, member);
  const installed = join(home, "node_modules", alias);
  await assert.rejects(readFile(join(installed, "jr.yaml")), { code: "ENOENT" });
  const pkg = JSON.parse(await readFile(join(installed, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.exports), ["./" + name]);
  checkModule(alias + "/" + name, member);
}
console.log("Magpie 完整包保留 JR 入口和两个 Node 模块；单选的 " + entries.length + " 个模块也能独立导入。");
