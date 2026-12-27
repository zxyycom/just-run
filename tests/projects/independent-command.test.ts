import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, symlink } from "node:fs/promises";
import { registerHooks } from "node:module";
import { basename, join, resolve } from "node:path";
import { test } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

test("只带 CLI 就能接普通函数；同一个命令改接动作后才需要声明和校验", async t => {
  const { file, put, home } = await projectWorkspace(t);
  const root = resolve(import.meta.dirname, "../../plugins");
  await cp(join(root, "cli"), file("cli"), { recursive: true, filter: path => basename(path) !== "node_modules" });
  await put("app/package.json", { private: true, type: "module" });
  await mkdir(file("app/node_modules/@just-run"), { recursive: true });
  await symlink(file("cli"), file("app/node_modules/@just-run/cli"), "junction");
  const example = file("cli/examples/command-tree");
  const notes = await readFile(join(example, "notes.mjs"), "utf8");
  await cp(join(example, "text.mjs"), file("app/text.mjs"));
  await put("app/notes.mjs", notes);
  function run(code: number, ...args: string[]) {
    const result = spawnSync(process.execPath, ["--no-global-search-paths", "notes.mjs", ...args], {
      cwd: file("app"), env: { HOME: file("user"), USERPROFILE: file("user"), JR_HOME: home, SystemRoot: process.env.SystemRoot },
      encoding: "utf8", timeout: 15_000, windowsHide: true,
    });
    assert.equal(result.status, code, result.stderr);
    return code ? result.stderr : result.stdout.trim();
  }
  assert.equal(run(0, "count", "  Notes  "), "5");
  assert.equal(run(0, "count", ""), "0");
  assert.match(run(0, "count", "--help"), /count <text>/);
  assert.match(run(2, "count"), /text/);

  // 声明和执行器的独立恢复由 actions-independent 验证。这里更换的是调用方，不改函数、命令签名或参数。
  await symlink(join(root, "actions"), file("app/node_modules/@just-run/actions"), "junction");
  await put("app/jr.yaml", { exports: { actions: { count: {
    module: "./text.mjs#count", schema: { type: "object", properties: { text: { type: "string", minLength: 1 } } },
  } } } });
  await put("app/notes.mjs", notes
    .replace('import { count } from "./text.mjs"', 'import { callAction } from "@just-run/actions"')
    .replace("count(input)", 'callAction("jr.yaml", _target, input)'));
  assert.equal(run(0, "count", "  Notes  "), "5");
  assert.match(run(1, "count", ""), /schema/);
  assert.match(run(2, "count"), /text/);
});

test("用已有选项绑定不加载槽位、执行器或 DSL；用 --config 执行不加载清单和选源", async t => {
  const { path, put } = await projectWorkspace(t);
  const entry = "./text.mjs#count";
  // 默认导出的钩子无效，不影响同一模块中的具名函数。
  await put("text.mjs", "export const count = s => s.trim().length; export default count; export const resume = 1;");
  const config = await put("config.yaml", { plugins: { count: entry } });
  await put("jr.yaml", { exports: { actions: { count: entry } } });
  const plugins = new URL("../../plugins/", import.meta.url).href;
  const slots = import.meta.resolve("@just-run/contracts/slots");
  const loaded = new Set<string>();
  const hooks = registerHooks({ load(url, context, next) {
    if (url.startsWith(plugins)) loaded.add(url.slice(plugins.length).split("/")[0]);
    if (url === slots) loaded.add("contracts/slots");
    return next(url, context);
  } });
  t.after(() => hooks.deregister());

  const { commandTarget, runAction } = await import("../../plugins/cli/target.ts");
  const target = commandTarget(entry, "count");
  assert.equal(target.kind, "module");
  const { loadModule } = await import("../../plugins/local/modules.ts");
  const options = { version: "1", slots: ["/value"] };
  const binding = await loadModule(target, path, "count", options);
  assert.deepEqual(binding.slots, ["/value"]);
  assert.equal(binding.plugin.resume, undefined);
  await assert.rejects(loadModule("./text.mjs", path, "step", options), /step.*text\.mjs.*resume/);
  await assert.rejects(loadModule("./text.mjs#absent", path, "step", options), /step.*text\.mjs.*absent/);
  assert(!loaded.has("contracts/slots"));
  assert(!loaded.has("execution"));
  assert(!loaded.has("dsl"));

  const input = "  Notes  ";
  assert.equal(await runAction("count", input, new Map([["count", binding]])), 5);
  assert(loaded.has("execution"));
  const { run } = await import("../../plugins/local/index.ts");
  async function count(source: { config: string } | { in: string }) {
    const result = await run({ ...source, target: "count", input });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ id: "default", result: 5 }]);
  }
  await count({ config });
  assert(loaded.has("dsl"));
  assert(!loaded.has("declarations") && !loaded.has("sources"));
  await count({ in: path });
  assert(loaded.has("declarations") && loaded.has("sources"));
});
