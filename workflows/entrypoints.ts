// node workflows/entrypoints.ts [just-run.min.mjs]，只在临时目录使用离线发行源。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { openProject } from "../packages/runtime/project.ts";
import { manageProject } from "../src/install.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-entry-"));
const home = process.env.JR_HOME = join(lab.path, "home");
const app = join(lab.path, "app");
await mkdir(app);
const cli = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, "../src/cli.ts");
function run(command: string, ...args: string[]) {
  return promisify(execFile)(process.execPath, [cli, ...args], {
    cwd: command === "jr" ? app : lab.path, windowsHide: true, timeout: 15000,
    env: { SystemRoot: process.env.SystemRoot, JR_HOME: home, JR_INVOKED_AS: command, HOME: lab.path, USERPROFILE: lab.path },
  });
}
async function output(command: string, ...args: string[]) {
  const { stdout, stderr } = await run(command, ...args);
  assert.equal(stderr, "");
  return stdout.trim();
}

const file = join(app, "jr.yaml");
const calls = join(app, "calls");
await writeFile(calls, "");
await writeFile(join(app, "copy.mjs"), `
import { appendFileSync } from "node:fs";
export default value => {
  const text = value.text ?? value;
  appendFileSync(new URL("calls", import.meta.url), text + "\\n");
  return text;
};`);
await writeFile(join(app, "fixed.yaml"), "run: {$copy: yaml}");
// 四条接线分别验证恰好满额和超额。无 uses 的父项由下方嵌套调用覆盖。
for (const cpu of [1, 2]) {
  await writeFile(file, JSON.stringify({
    limits: { cpu: 1 },
    exports: {
      actions: { copy: { module: "./copy.mjs", uses: { cpu } } },
      cli: { sample: { commands: { "echo <text>": { call: "$copy" }, fixed: { call: "./fixed.yaml" } } } },
    },
  }));
  const runtime = await openProject(file);
  try {
    const direct = ["jr", "sample", "echo", "direct"] as const;
    const fixed = ["jr", "sample", "fixed"] as const;
    const batch = ["global-jr", "run", "--project", "app", "copy", "batch"] as const;
    if (cpu === 1) {
      assert.equal(await output(...direct), "direct");
      assert.equal(await output(...fixed), "yaml");
      assert.deepEqual(JSON.parse(await output(...batch)), [{ id: "default", result: "batch" }]);
      assert.equal(await runtime.call("copy", "api"), "api");
    } else {
      const stderr = /cpu.*需要 2.*上限 1/;
      for (const [command, ...args] of [direct, fixed, batch]) {
        await assert.rejects(run(command, ...args), { code: 1, stdout: "", stderr });
      }
      await assert.rejects(runtime.call("copy", "api"), stderr);
    }
    assert.equal(await readFile(calls, "utf8"), "direct\nyaml\nbatch\napi\n");
    console.log("四入口 cpu =", cpu, "通过");
  } finally {
    await runtime.close();
  }
}

// 子项实际取得唯一额度后取消；用另一调用观察占用，不靠睡眠推测调度时序。
const nested = join(app, "nested.mjs");
await writeFile(nested, `
export const started = Promise.withResolvers();
export const hold = async (_, ctx) => {
  started.resolve();
  await new Promise(resolve => ctx.signal.addEventListener("abort", resolve, { once: true }));
  ctx.signal.throwIfAborted();
};
export const available = (_, ctx) => ctx.setUsage({ cpu: 1 }).ok;
`);
await writeFile(join(app, "hold.yaml"), "run: {$hold: null}");
await writeFile(file, `limits: {cpu: 1}
exports:
  actions:
    via: ./hold.yaml
    read: {module: ./hold.yaml, readOnly: true}
    hold: {module: ./nested.mjs#hold, uses: {cpu: 1}}
    available: ./nested.mjs#available
`);
const nestedRuntime = await openProject(file);
const controller = new AbortController();
try {
  const { started } = await import(pathToFileURL(nested).href);
  await assert.rejects(nestedRuntime.call("read", null, { signal: AbortSignal.timeout(5000) }), /只读/);
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
  const work = nestedRuntime.call("via", null, { signal });
  await Promise.race([started.promise, work]);
  assert.equal(await nestedRuntime.call("available", null), false);
  controller.abort();
  await assert.rejects(work, { status: "cancelled" });
  assert.equal(await nestedRuntime.call("available", null), true);
  console.log("嵌套只读、取消传递与归还父环境额度通过");
} finally {
  controller.abort();
  await nestedRuntime.close();
}

// 同名动作来自两份真实锁，工作目录无项目，显式选择不改变请求文件的相对路径。
const feed = join(home, "sources/local/stamp");
const versions: Record<string, string> = {};
for (const version of ["1.0.0", "2.0.0"]) {
  const dir = join(feed, version);
  await mkdir(dir, { recursive: true });
  const code = "export default () => " + JSON.stringify(version);
  await writeFile(join(dir, "main.mjs"), code);
  await writeFile(join(dir, "jr.yaml"), JSON.stringify({
    name: "stamp", version, exports: { actions: { mark: "main.mjs" } },
    artifacts: { default: { "main.mjs": { url: "./main.mjs", sha256: hash("sha256", code) } } },
  }));
  versions[version] = "./" + version + "/jr.yaml";
}
await writeFile(join(feed, "jr.yaml"), JSON.stringify({ name: "stamp", versions }));
await writeFile(file, "plugins: {stamp: '1.0.0'}");
await manageProject("install", {}, file);
await manageProject("use", { target: "stamp@2.0.0" });
await writeFile(join(lab.path, "check.yaml"), "run: {$stamp.mark: null}");
const local = await openProject({ project: app });
const global = await openProject({ global: true });
try {
  for (const [env, expected] of [[local, "1.0.0"], [global, "2.0.0"], [local, "1.0.0"]] as const) {
    assert.equal(await env.call("stamp.mark", null), expected);
  }
  await local.close();
  await assert.rejects(local.call("stamp.mark", null), /已关闭/);
  assert.equal(await global.call("stamp.mark", null), "2.0.0");
  for (const [options, result] of [[["--project", "app"], "1.0.0"], [["--global"], "2.0.0"]] as const) {
    assert.deepEqual(JSON.parse(await output("global-jr", "run", ...options, "check.yaml")), [{ id: "default", result }]);
  }
  await assert.rejects(run("global-jr", "run", "check.yaml"), { code: 1, stderr: /找不到 jr.yaml/, stdout: "" });
  await assert.rejects(run("global-jr", "run", "--project", "absent", "check.yaml"),
    { code: 1, stderr: /absent.*jr.yaml/, stdout: "" });
  console.log("跨目录选源、两份锁、交错调用与独立关闭通过");
} finally {
  await Promise.all([local.close(), global.close()]);
}
