// node plugins/extensions/system-one/test/consumer.integration.ts <受信的 JR 构建目录>
// 先在源码副本运行 bun run setup:plugin extensions/system-one；PATH 需有 pnpm 11.9.0、Bun 和 tar，
// pnpm_config_store_dir 和 pnpm_config_cache_dir 分别指定预热的离线存储和元数据缓存；
// 共享缓存可先复制到临时目录。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [, , build, ...rest] = process.argv;
const store = process.env.pnpm_config_store_dir;
const cache = process.env.pnpm_config_cache_dir;
assert(build && !rest.length && store && cache,
  "请传入 JR 构建目录，并设置 pnpm_config_store_dir 和 pnpm_config_cache_dir 指向已有离线缓存");
const jr = await realpath(resolve(build));
const cli = join(jr, "just-run.min.mjs");
assert((await lstat(cli)).isFile(), "JR 构建目录缺少 just-run.min.mjs");
const plugins = resolve(import.meta.dirname, "../..");
await using temp = await mkdtempDisposable(join(tmpdir(), "jr-system-one-consumer-"));
const root = await realpath(temp.path);
const home = join(root, "home"), scratch = join(root, "tmp");
const globalProject = join(home, "jr");
await mkdir(home);
await mkdir(scratch);
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  HOME: home, USERPROFILE: home, APPDATA: join(home, "roaming"), LOCALAPPDATA: join(home, "local"),
  JR_HOME: globalProject, JR_INVOKED_AS: "global-jr", PNPM_HOME: join(home, "pnpm"),
  XDG_CONFIG_HOME: join(home, "config"), XDG_CACHE_HOME: join(home, "cache"), XDG_DATA_HOME: join(home, "data"),
  TMPDIR: scratch, TMP: scratch, TEMP: scratch,
  NPM_CONFIG_USERCONFIG: devNull, PNPM_CONFIG_USERCONFIG: devNull, COREPACK_ENABLE_NETWORK: "0",
  pnpm_config_store_dir: resolve(store), pnpm_config_cache_dir: resolve(cache), pnpm_config_offline: "true",
  // 阻止 JR 和插件的 fetch；pnpm 自身走离线模式。
  NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(
    'globalThis.fetch = () => { throw new Error("专项联验不允许发起请求"); };',
  ),
};

function node(cwd: string, ...args: string[]) {
  const { error, status, stdout, stderr } = spawnSync(process.execPath, args,
    { cwd, env, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  if (error) throw error;
  assert.equal(status, 0, `node ${args.join(" ")}\n${stderr || stdout}`);
  return stdout;
}

async function consumer(name: string, ignoredOptionalDependencies: string[] = []) {
  const app = join(root, name);
  const archive = name + ".tgz";
  await mkdir(app);
  await writeFile(join(app, "package.json"), JSON.stringify({ name: name + "-consumer", version: "1.0.0", private: true }));
  await writeFile(join(app, "jr.yaml"), `name: ${name}-consumer\nversion: 1.0.0\n`);
  if (ignoredOptionalDependencies.length) {
    await writeFile(join(app, "pnpm-workspace.yaml"), JSON.stringify({ ignoredOptionalDependencies }));
  }
  node(join(plugins, name), cli, "pack", join(app, archive));
  node(app, cli, "add", "./" + archive, "--in", ".");
  return app;
}

const magpie = await consumer("magpie");
node(magpie, "--input-type=module", "--eval", `
  import assert from "node:assert/strict";
  import native from "@just-run/magpie/native";
  assert.equal(typeof native, "function");
`);
console.log("Magpie：可从已安装的插件包导入 /native，未执行发送或查询。");

const omitted = ["@just-run/metrics"];
const app = await consumer("system-one", omitted);
const fixtures = join(app, "node_modules/@just-run/system-one/examples/offline");
for (const name of ["transport.mjs", "request.yaml"]) {
  await copyFile(join(fixtures, name), join(app, name));
}
await writeFile(join(app, "jr.yaml"), `name: system-one-consumer
version: 1.0.0
plugins:
  system-one: {package: "@just-run/system-one"}
  offline: ./transport.mjs
resources: [transport.mjs, request.yaml]
exports:
  cli:
    review:
      commands:
        judge: system-one#cli/system-one
`);
const bundle = join(root, "consumer.install.mjs"), installed = join(root, "installed");
node(app, cli, "bundle", bundle, "--jr", jr, "--in", ".");
await rename(app, join(root, "retired"));
node(root, bundle, "--dir", installed);

const rows: unknown = JSON.parse(node(installed, "start.mjs", "jr", "run", "--in", ".", "request.yaml"));
assert(Array.isArray(rows) && rows.length === 1, "应返回一条合成答案");
assert.partialDeepStrictEqual(rows[0], {
  result: { via: "$offline", answers: { arrived: { type: "boolean", probability: 1 } } },
});

const project = join(installed, "project");
const modules = join(project, "node_modules");
const systemOne = await realpath(join(modules, "@just-run/system-one"));
const manifest: unknown = JSON.parse(await readFile(join(systemOne, "package.json"), "utf8"));
assert(manifest && typeof manifest === "object" && "optionalDependencies" in manifest);
const declared = manifest.optionalDependencies;
assert(declared && typeof declared === "object");
assert(Object.hasOwn(declared, "@just-run/metrics"));
assert(Object.hasOwn(declared, "@just-run/settings"));
assert(!Object.hasOwn(declared, "@just-run/magpie"));
for (const name of [...omitted, "@just-run/magpie"]) {
  // 同时检查项目顶层和 pnpm 实际包旁的传递依赖，不能只检查直接依赖。
  await assert.rejects(lstat(join(modules, name)), { code: "ENOENT" });
  await assert.rejects(lstat(join(dirname(dirname(systemOne)), name)), { code: "ENOENT" });
}
delete env.JR_INVOKED_AS; // 挂载由默认 jr 入口在当前项目发现，不走 global-jr。
const cliInProject = "../jr/just-run.min.mjs";
const model = "baseten/bison-1";
const catalog: unknown = JSON.parse(node(project, cliInProject, "review", "judge", "models", model));
assert.partialDeepStrictEqual(catalog, { model, gateways: { openrouter: null, vercel: null } });
const schema: unknown = JSON.parse(node(project, cliInProject, "review", "judge", "schema"));
assert(schema && typeof schema === "object" && "properties" in schema);
assert(schema.properties && typeof schema.properties === "object" && Object.hasOwn(schema.properties, "input"));
assert(Object.hasOwn(schema.properties, "account"));

// 从消费目录按公开子路径加载制品。检查时即使不能导入 Settings，也能得到和命令一致的结果。
const sample = join(root, "single.json");
await writeFile(sample, JSON.stringify({ format: "vercel", model: "nace-ai/drex-max-v2",
  input: "包裹已签收。", questions: { arrived: { boolean: "包裹已送达吗？" } } }));
const checked: unknown = JSON.parse(node(project, "--input-type=module", "--eval", `
  import { readFileSync } from "node:fs";
  import { registerHooks } from "node:module";
  registerHooks({ resolve(name, ctx, next) {
    if (name.startsWith("@just-run/") && name !== "@just-run/system-one/inspect") throw Error(name);
    return next(name, ctx);
  } });
  const { inspect } = await import("@just-run/system-one/inspect");
  console.log(JSON.stringify(inspect(JSON.parse(readFileSync(process.argv[1], "utf8")))));
`, sample));
assert.partialDeepStrictEqual(checked, { mode: "check", questions: ["arrived"] });
assert.deepEqual(checked, JSON.parse(node(project, cliInProject, "review", "judge", sample)));

// 动态选择默认回调。安装后才准备全局项目，确保运行时不会借用作者目录。
const settings = join(home, ".config/jr/settings");
const requests = join(settings, "@just-run/system-one/settings.jr");
await mkdir(globalProject, { recursive: true });
await mkdir(requests, { recursive: true });
await copyFile(join(project, "transport.mjs"), join(globalProject, "transport.mjs"));
await writeFile(join(globalProject, "jr.yaml"), "exports: {actions: {select: ./select.mjs, send: ./transport.mjs}}\n");
await writeFile(join(globalProject, "select.mjs"), 'export default () => ({via: "offline"});');
await writeFile(join(requests, "via.yaml"), "provides: [via]\nrun: {$select: {}}\n");
await writeFile(join(settings, ".providers.yaml"), JSON.stringify({ providers: {
  offline: { use: "action", with: { action: "send" },
    allow: [{ plugin: "@just-run/system-one", profile: "default", field: "via" }] },
} }));
const sent: unknown = JSON.parse(node(project, cliInProject, "review", "judge", "run", sample));
assert.partialDeepStrictEqual(sent, { via: "$send", answers: { arrived: { type: "boolean", probability: 1 } } });
console.log("System One：离线安装后未装 Magpie 和 Metrics，显式通道与全局设置选择的合成通道均能处理判断题。");
