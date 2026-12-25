// 同一份插件包，两个独立的消费项目和锁。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pnpm } from "../../plugins/pnpm/pnpm.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr-optional-plugin-"));
const at = (...parts: string[]) => join(temp.path, ...parts);
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: temp.path, USERPROFILE: temp.path, JR_HOME: at("home"), PNPM_HOME: at("pnpm"),
  TEMP: temp.path, TMP: temp.path, TMPDIR: temp.path, XDG_CACHE_HOME: at("cache"),
  XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), pnpm_config_offline: "true",
  pnpm_config_store_dir: at("store"),
};
const cli = join(import.meta.dirname, "../../plugins/just-run/cli.ts");
function run(directory: string, command: string, ...args: string[]) {
  return execFileSync(process.execPath, [cli, command, ...args], {
    cwd: at(directory), encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
    env: { ...env, JR_INVOKED_AS: command === "judge" ? "jr" : "global-jr" },
  }).trim();
}
const put = (path: string, value: unknown) => writeFile(at(path), typeof value === "string" ? value : JSON.stringify(value));
const extra = "@fixture/extra";
for (const dir of ["extra", "author", "full", "local"]) await mkdir(at(dir));
await put("extra/package.json", { name: extra, version: "1.0.0" });
await put("extra/jr.yaml", { exports: { actions: { refresh: "./refresh.mjs" } } });
await put("extra/refresh.mjs", `import { appendFileSync } from "node:fs";
export default () => { appendFileSync("calls", "1"); return "fresh"; };`);
await (await pnpm(at("extra"), env))(["pack", "--out", at("extra.tgz")]);

await put("author/package.json", { name: "catalog", version: "1.0.0", optionalDependencies: { [extra]: "1.0.0" } });
await put("author/jr.yaml", {
  name: "catalog", version: "1.0.0", settings: { id: "catalog", fields: { locale: "zh" } },
  plugins: {
    extra: { package: extra, optional: true },
    read: { module: "./read.mjs", slots: ["/options"], callbacks: { "/refresh": {} } },
  },
  exports: {
    cli: { tool: { commands: { check: "$check", "models [--refresh]": "./models.yaml" } } },
    actions: { check: "./check.mjs", models: "./models.yaml" },
  },
});
await put("author/check.mjs", 'export default () => "pong";');
await put("author/models.yaml", "run: {$read: {options: {$input: {}}, refresh: {$extra.refresh: {}}}}");
await put("author/read.mjs", `export default async ({options, refresh}, ctx) =>
  (await ctx.get(options)).refresh ? ctx.call(refresh, {}) : "local";`);
const workspace = { overrides: { [extra]: "file:../extra.tgz" } };
function checkPreview(dir: string, installed: boolean) {
  const [check] = JSON.parse(run(dir, "preview", "lib.check", "{}"));
  assert.equal(check.action, "lib.check");
  assert.equal(check.unverifiedCallbacks, undefined);
  const [models] = JSON.parse(run(dir, "preview", "lib.models", "{}"));
  assert.equal(models.action, "lib.models");
  assert.deepEqual(models.unverifiedCallbacks, installed ? undefined : [{ action: "extra.refresh", alias: "extra", package: extra }]);
}
await put("author/pnpm-workspace.yaml", workspace);
run("author", "install", "--project", ".");
run("author", "pack", "../catalog.tgz");
await rename(at("author"), at("retired"));

for (const [dir, installed] of [["full", true], ["local", false]] as const) {
  // 缺席侧仍然有消费方自己的同名必需依赖，不能用它替代提供方省略的依赖。
  const own = installed ? {} : { [extra]: "file:../extra.tgz" };
  await put(dir + "/package.json", { name: dir, private: true, dependencies: { catalog: "file:../catalog.tgz", ...own } });
  await put(dir + "/pnpm-workspace.yaml", { ...workspace, ignoredOptionalDependencies: installed ? [] : [extra] });
  await put(dir + "/jr.yaml", { plugins: { lib: { package: "catalog" } }, exports: { cli: { judge: "lib#cli/tool" } } });
  run(dir, "install", "--project", ".");
  if (!installed) assert.equal(JSON.parse(await readFile(at(dir, "node_modules", extra, "package.json"), "utf8")).name, extra);
  assert.partialDeepStrictEqual(JSON.parse(run(dir, "plugin", "list", "--project", ".")), [{ name: "judge" }]);
  assert.partialDeepStrictEqual(JSON.parse(run(dir, "settings", "list", "--project", ".")), [{ id: "catalog" }]);
  await put(dir + "/calls", "");
  checkPreview(dir, installed);
  assert.equal(run(dir, "judge", "check"), "pong");
  assert.equal(run(dir, "judge", "models"), "local");
  assert.equal(await readFile(at(dir, "calls"), "utf8"), "");
  if (installed) {
    assert.equal(run(dir, "judge", "models", "--refresh"), "fresh");
  } else {
    assert.throws(() => run(dir, "judge", "models", "--refresh"), {
      status: 1, stderr: /\$extra\.refresh.*extra.*@fixture\/extra.*未安装/,
    });
  }
  assert.equal(await readFile(at(dir, "calls"), "utf8"), installed ? "1" : "");
}
console.log("同一插件包改挂后按消费方安装的依赖刷新；缺席时普通查询和设置发现仍可用。");
