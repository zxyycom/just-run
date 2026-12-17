// node workflows/root-manifest.ts：在临时副本中改动来源项目，核对两种发行入口。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { object } from "../src/model.ts";

const root = resolve(import.meta.dirname, "..");
await using lab = await mkdtempDisposable(join(tmpdir(), "jr manifest-"));
const project = join(lab.path, "source");
const app = join(lab.path, "consumer");
const env = { ...process.env, JR_HOME: join(lab.path, "home"), JR_INVOKED_AS: "global-jr" };
await mkdir(project);
await mkdir(app);
for (const path of [
  "src", "requests", "package.json", "vendor/scheduler-core/src",
  "plugins/just-run", "plugins/build", "plugins/declarations", "plugins/dsl", "plugins/cli", "plugins/yaml.ts",
]) {
  await cp(join(root, path), join(project, path), { recursive: true });
}
await symlink(join(root, "node_modules"), join(project, "node_modules"), process.platform === "win32" ? "junction" : "dir");

function run(cwd: string, entry: string, ...args: string[]) {
  return execFileSync(process.execPath, [entry, ...args], {
    cwd, env, encoding: "utf8", stdio: "pipe", windowsHide: true, timeout: 45_000,
  }).trim();
}

await cp(join(root, "jr.yaml"), join(project, "jr.yaml"));
const local = join(project, "plugins/just-run/local");
const manifest = join(local, "jr.yaml");
const doc: unknown = parse(await readFile(manifest, "utf8"));
assert(object(doc) && object(doc.exports) && object(doc.exports.cli));
const commands = doc.exports.cli;
const execute = "run <target> [input]";
const preview = "preview <target> [input]";
assert(commands[execute] && commands[preview]);
commands[execute] = structuredClone(commands[preview]);
// 换掉公开选项名，仍把配置路径交给原动作的 config 字段。
assert(object(doc.defs) && object(doc.defs.local));
const localOptions = doc.defs.local.options;
assert(object(localOptions) && object(localOptions.config));
localOptions.settings = { ...localOptions.config, field: "config" };
delete localOptions.config;
doc.defs.local.exclusive = ["settings", "version"];
await writeFile(manifest, stringify(doc));
await writeFile(join(app, "jr.yaml"), "exports: {cli: {run: ./own.mjs}}");
await writeFile(join(app, "own.mjs"), 'console.log("local command");');
await writeFile(join(app, "echo.mjs"), "export default text => text;");
await writeFile(join(app, "config.yaml"), "plugins: {configured: ./echo.mjs}");
const src = join(project, "src/cli.ts");
const out = join(lab.path, "dist");
run(project, join(root, "src/cli.ts"), "build", out);
for (const entry of [src, join(out, "just-run.min.mjs")]) {
  const localRun = execFileSync(process.execPath, [entry, "run"], {
    cwd: app, env: { ...env, JR_INVOKED_AS: "jr" }, encoding: "utf8", windowsHide: true,
  });
  assert.equal(localRun.trim(), "local command");
  assert.match(run(app, entry, "--help"), /Just Run/);
  assert.doesNotMatch(run(app, entry, "project", "inspect", "--help"), /--source/);
  assert.throws(() => run(app, entry, "project", "--source", "local", "inspect"), { status: 2, stderr: /--source/ });
  const target = run(app, entry, "run", "--settings", "config.yaml", "configured", "--help");
  const [task] = JSON.parse(target);
  assert.equal(task.action, "configured");
  assert.equal(task.input, "--help");
  assert(!("result" in task));
  const help = run(app, entry, "run", "--help");
  assert.match(help, /--settings/);
  assert.equal(help.replaceAll("jr run", "jr preview"), run(app, entry, "preview", "--help"));
  assert.throws(() => run(app, entry, "service", "health", "extra"), { status: 2, stderr: /service health/ });
  assert.throws(() => run(app, entry, "setup", "--profile", join(app, "profile"), "--apply", "--remove"),
    { status: 2, stderr: /互斥/ });
}
console.log("本地与全局命令独立；修改来源项目的绑定与选项后，源码和独立制品行为一致");

// 静态检查不加载业务代码。
const entry = join(local, "index.ts");
await writeFile(entry, await readFile(entry, "utf8") + '\nthrow new Error("检查清单不应初始化 local");\n');
const expanded = JSON.parse(run(local, src, "project", "inspect", manifest));
assert(!("defs" in expanded));
assert.equal(expanded.exports.cli[execute].call, expanded.exports.cli[preview].call);
