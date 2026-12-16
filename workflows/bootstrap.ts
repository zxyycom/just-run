// node workflows/bootstrap.ts <第二轮构建目录>
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { access, appendFile, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "..");
const dist = resolve(process.argv[2] ?? "dist");
const cli = join(dist, "just-run.min.mjs");
await using test = await mkdtempDisposable(join(tmpdir(), "jr bootstrap "));
const home = join(test.path, "home");
const feed = join(test.path, "feed");
const app = join(test.path, "app");
const env = { ...process.env, JR_HOME: home };
await mkdir(app);

async function invoke(entry: string, cwd: string, ...args: string[]) {
  const { stdout } = await run(process.execPath, ["--no-global-search-paths", entry, ...args], {
    cwd, env, windowsHide: true, timeout: 30_000,
  });
  return stdout;
}

await invoke(cli, root, "publish", dist, feed);
const { projects } = JSON.parse(await invoke(cli, app, "install", join(feed, "jr.yaml")));
const [file] = projects;
const installed = join(dirname(file), JSON.parse(await readFile(file, "utf8")).exports.cli.jr);
assert.match(await invoke(installed, app, "--help"), /Just Run/);

// 首装面对缺失的依赖和同名作者命令，只能使用已随附的管理能力。
const marker = join(app, "loaded");
const code = `import { writeFileSync } from "node:fs";
writeFileSync("loaded", "yes");
export default value => {
  if (value === "trap") throw new Error("不应执行作者的 install");
  return value;
};`;
await writeFile(join(test.path, "mark.mjs"), code);
await writeFile(join(test.path, "stamp.yaml"), JSON.stringify({
  name: "stamp", version: "1.0.0", description: "标记输入",
  exports: { actions: { mark: "mark.mjs" } },
  artifacts: { default: { "mark.mjs": { url: "./mark.mjs", sha256: hash("sha256", code) } } },
}));
await writeFile(join(app, "jr.yaml"), [
  "plugins: {marker: ../stamp.yaml}",
  "commands: {install: ./trap.yaml}",
].join("\n"));
await writeFile(join(app, "trap.yaml"), "run: {$marker.mark: trap}");
const jr = (...args: string[]) => invoke(installed, app, ...args);
await jr("install");
const lock = JSON.parse(await readFile(join(app, "jr.lock"), "utf8"));
assert.equal(lock.plugins.marker.version, "1.0.0");
await rename(join(test.path, "stamp.yaml"), join(test.path, "offline.yaml"));
const items = JSON.parse(await jr("plugin", "list"));
const info = JSON.parse(await jr("plugin", "info", "marker.mark"));
assert.deepEqual(items.find((item: { name: string }) => item.name === "marker.mark"), info);
assert.equal(info.project, "stamp");
assert.equal(info.version, "1.0.0");
assert.equal(info.description, "标记输入");
assert.equal(info.example, "run: {$marker.mark: hello}");
await assert.rejects(access(marker), { code: "ENOENT" });
assert.equal(JSON.parse(await jr("preview", "marker.mark", "hello"))[0].input, "hello");
await access(marker);
assert.deepEqual(JSON.parse(await jr("run", "marker.mark", "hello")), [{ id: "default", result: "hello" }]);
console.log("bootstrap: 本地发布、全新安装、静态发现、受信预览与调用通过");

// 同一组请求在源码和独立发行版之间不能改变惰性求值与共享范围。
await writeFile(join(app, "wrap.mjs"), 'export default (input, ctx) => input.read ? ctx.get(input.value) : "skip";');
const calls = join(app, "calls.log");
await writeFile(join(app, "count.mjs"), `import { appendFileSync } from "node:fs";
export default value => { appendFileSync("calls.log", value); return value; };`);
await writeFile(join(app, "once.mjs"), 'export { default } from "./count.mjs"; export const key = () => "shared";');
await writeFile(join(app, "local.yaml"), `plugins:
  wrap: {module: ./wrap.mjs, slots: [/value]}
  once: {module: ./once.mjs, schema: {type: string}, resultSchema: {type: string}}
  count: ./count.mjs
  bad: {module: ./count.mjs, resultSchema: {type: number}}
`);
await writeFile(join(app, "calls.yaml"), `tasks:
  - {id: skip, run: {$wrap: {read: false, value: {$count: ignored}}}}
  - {id: one, run: {$once: a}}
  - {id: two, run: {$once: b}}
  - {id: three, run: {$count: x}}
  - {id: four, run: {$count: x}}
`);
await writeFile(join(app, "duplicate.yaml"), "run: {$once: x}\nrun: {$once: y}\n");
await writeFile(join(app, "invalid.yaml"), "run: {$once: 42}\n");
for (const entry of [join(root, "src/cli.ts"), installed]) {
  const local = (...args: string[]) => invoke(entry, app, "run", "--config", "local.yaml", ...args);
  await writeFile(calls, "");
  const rows: { result: string }[] = JSON.parse(await local("calls.yaml"));
  const shared = rows[1].result;
  assert(["a", "b"].includes(shared));
  assert.deepEqual(rows.map(row => row.result), ["skip", shared, shared, "x", "x"]);
  await assert.rejects(local("duplicate.yaml"), { code: 1, stderr: /重复键/ });
  await assert.rejects(local("invalid.yaml"), { code: 1, stderr: /once.*schema/ });
  assert.deepEqual([...(await readFile(calls, "utf8"))].sort(), [shared, "x", "x"]);
  await assert.rejects(local("bad", "hello"), { code: 1, stderr: /bad.*resultSchema/ });
}
console.log("源码与发行版：未取用 0 次、同键 1 次、无键 2 次，重复键与输入输出校验一致");

// 选版只改变指定项目：另一个依赖仍是第一版，公开命令参数透传。
const helper = 'export default () => 1;';
await writeFile(join(test.path, "helper.mjs"), helper);
await writeFile(join(test.path, "helper.yaml"), JSON.stringify({
  name: "helper", version: "1.0.0", exports: { actions: { version: "helper.mjs" } },
  artifacts: { default: { "helper.mjs": { url: "helper.mjs", sha256: hash("sha256", helper) } } },
}));
await writeFile(join(app, "jr.yaml"), "plugins: {marker: ../versions.yaml, helper: ../helper.yaml}");
for (const v of [1, 2]) {
  const action = "export default () => " + v;
  const command = "console.log(JSON.stringify([" + v + ", ...process.argv.slice(2)]))";
  await writeFile(join(test.path, v + "-action.mjs"), action);
  await writeFile(join(test.path, v + "-cli.mjs"), command);
  await writeFile(join(test.path, "versions.yaml"), JSON.stringify({
    name: "stamp", version: v + ".0.0", description: "接口与命令共同选版",
    exports: { actions: { mark: { module: "mark.mjs", schema: { const: "v" + v } } }, cli: { stamp: "cli.mjs" } },
    artifacts: { default: {
      "mark.mjs": { url: v + "-action.mjs", sha256: hash("sha256", action) },
      "cli.mjs": { url: v + "-cli.mjs", sha256: hash("sha256", command) },
    } },
  }));
  if (v === 1) await jr("update");
  else await jr("install", "../versions.yaml");
}
// 项目外能发现本机命令，但不能把显式选版静默降为本机默认版。
assert.equal(JSON.parse(await invoke(installed, test.path, "plugin", "info", "stamp")).version, "2.0.0");
await assert.rejects(invoke(installed, test.path, "plugin", "info", "stamp", "--version", "marker@8.0.0"),
  { code: 1, stderr: /jr\.yaml/ });
const select = ["--version", "marker@2.0.0"];
assert.deepEqual(JSON.parse(await jr(...select, "marker.stamp", "--version")), [2, "--version"]);
assert.deepEqual(JSON.parse(await jr("marker.stamp")), [1]);
assert.equal(JSON.parse(await jr("plugin", "info", "marker.mark", ...select)).version, "2.0.0");
// 预览不显示版本，用互斥输入让同一请求只在第二版通过预检。
await writeFile(join(app, "pair.yaml"), "tasks: [{id: m, run: {$marker.mark: v2}}, {id: h, run: {$helper.version: x}}]");
await assert.rejects(jr("preview", "pair.yaml"), { code: 1, stderr: /marker\.mark.*schema/ });
const preview = JSON.parse(await jr("preview", ...select, "pair.yaml"));
assert.partialDeepStrictEqual(preview[0], { id: "m", action: "marker.mark", input: "v2" });
const expected = [{ id: "m", result: 2 }, { id: "h", result: 1 }];
assert.deepEqual(JSON.parse(await jr("run", ...select, "pair.yaml")), expected);
// 作为项目命令执行同一请求时，重新加载清单仍须沿用这次选版。
await appendFile(join(app, "jr.yaml"), "\nexports: {cli: {pair: ./pair.yaml}}");
assert.deepEqual(JSON.parse(await jr(...select, "pair")), expected);
// 新缓存只有本机第二版。锁定版本缺件时预览和执行都不能回退到它。
env.JR_HOME = join(test.path, "fresh-home");
await jr("install", "../versions.yaml");
for (const command of ["preview", "run"]) {
  await assert.rejects(jr(command, "marker.mark", "v1"), { code: 1, stderr: /stamp@1\.0\.0.*versions\.yaml.*jr install/ });
}
await jr("install");
assert.equal(JSON.parse(await jr("run", "marker.mark", "v1"))[0].result, 1);
console.log("命令、预览与动作按别名临时选版，同层依赖不变，锁版缺件拒绝换版并按锁恢复");
