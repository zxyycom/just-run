import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, symlink } from "node:fs/promises";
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
