import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createSettings } from "../../plugins/settings/index.ts";
import { readProjectDefinition } from "../../src/manifest.ts";
import { commandTree, runStructuredCommand } from "../../src/project.ts";
import { helpExamples } from "../support/help.ts";
import { projectWorkspace } from "../support/workspace.ts";

function output(expected: number, status: number | null, stdout: string, stderr: string) {
  assert.equal(status, expected, stderr);
  assert.equal(expected === 0 ? stderr : stdout, "");
  return expected === 0 ? stdout : stderr;
}

async function workspace(t: TestContext) {
  const dir = await projectWorkspace(t);
  const user = dir.file("user");
  const cwd = process.cwd();
  dir.cleanup.defer(() => process.chdir(cwd));
  process.chdir(dir.path);
  for (const key of ["HOME", "USERPROFILE"]) {
    const prior = process.env[key];
    dir.cleanup.defer(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
    process.env[key] = user;
  }
  assert.equal(homedir(), user);

  // 参数矩阵复用根命令树；真实进程另验启动、跨进程读回、编辑器环境及失败输出。
  const project = await readProjectDefinition(join(import.meta.dirname, "../../jr.yaml"));
  const tree = await commandTree(project, "global-jr");
  async function run(status: number, ...args: string[]) {
    const result = await runStructuredCommand(tree, ["settings", ...args]);
    return output(status, result.exitCode, result.stdout, result.stderr);
  }
  function cli(status: number, ...args: string[]) {
    const entry = join(import.meta.dirname, "../../src/cli.ts");
    const result = spawnSync(process.execPath, [entry, "settings", ...args], {
      cwd: dir.path, encoding: "utf8", timeout: 15_000, windowsHide: true,
      env: {
        JR_INVOKED_AS: "global-jr", JR_HOME: dir.home, HOME: user, USERPROFILE: user,
        SystemRoot: process.env.SystemRoot,
      },
    });
    if (result.error) throw result.error;
    return output(status, result.status, result.stdout, result.stderr);
  }
  return { ...dir, user, run, cli };
}

test("settings 帮助列出八个入口，写操作在分派前要求显式指定层", async t => {
  const { run } = await workspace(t);
  const help = await run(0, "--help");
  for (const name of ["list", "init", "schema", "edit", "get", "set", "explain", "check"]) {
    assert(help.includes("\n  " + name + " "), help);
  }
  const usage = await run(0, "set", "--help=cli");
  assert.deepEqual(helpExamples(usage), ["global-jr settings set image quality 90 --scope user"]);
  for (const args of [["init", "image"], ["edit", "image"], ["set", "image", "quality", "90"]]) {
    assert.match(await run(2, ...args), /--scope/);
  }
});

test("settings 按项目查声明，分别检查单层与合并结果，CLI 和 Node 读到同一值与来源", async t => {
  const { put, file, user, run, cli } = await workspace(t);
  const settings = {
    id: "@fixture/image",
    secrets: ["credentials"],
    schema: {
      type: "object", required: ["format"],
      properties: {
        format: { type: "string" },
        quality: { type: "integer", minimum: 1, maximum: 100, default: 80 },
        // 合法的无类型分支也不能让编译器把内部投影路径写到成功命令的 stderr。
        scale: { oneOf: [{ minimum: 1 }, { maximum: 100 }] },
        credentials: { type: "object" },
      },
    },
  };
  await put("provider/jr.yaml", {
    name: "images", version: "1.2.3", settings,
    exports: { cli: { image: { call: "./unused.mjs" } } },
  });
  const project = ["--project", "provider"];
  const json = async (...args: string[]): Promise<unknown> => JSON.parse(await run(0, ...project, ...args));
  assert.deepEqual(await json("list"), [{ name: "image", id: "@fixture/image", version: "1.2.3" }]);
  const schema = await json("schema", "image");
  const base = join(user, ".config/jr/settings/@fixture/image");
  const yaml = join(base, "settings.yaml");
  const schemaFile = join(base, "settings.schema.json");
  assert(!existsSync(base));
  assert.deepEqual(await json("init", "image", "--scope", "user"), { file: yaml, schemaFile });
  assert.deepEqual(JSON.parse(readFileSync(schemaFile, "utf8")), schema);
  assert.match(cli(1, "edit", "image", ...project, "--scope", "user"), /EDITOR/);

  const directory = file(".jr-settings/@fixture/image/settings.yaml");
  assert.deepEqual(await json("set", "image", "quality", "90", "--scope", "directory"), { file: directory });
  assert.deepEqual(await json("check", "image", "--scope", "directory"), { ok: true, scope: "directory", file: directory });
  assert.match(await run(1, "check", "image", ...project), /format/);
  assert.deepEqual(await json("set", "image", "format", "webp", "--scope", "user"), { file: yaml });
  assert.deepEqual(await json("check", "image"), { ok: true });

  const values = { format: "webp", quality: 90 };
  const expected = { values, sources: { format: "user", quality: "directory" } };
  assert.deepEqual(await json("get", "image"), values);
  assert.deepEqual(JSON.parse(cli(0, "explain", "image", ...project)), expected);
  assert.deepEqual(await createSettings(settings).resolve(), expected);
  assert.match(await run(1, ...project, "get", "image", "--profile", "missing"), /profile/);

  const original = readFileSync(yaml, "utf8");
  const invalid = await run(1, ...project, "set", "image", "quality", "PRIVATE_MARKER", "--scope", "user");
  assert.match(invalid, /quality/);
  assert.doesNotMatch(invalid, /PRIVATE_MARKER/);
  const secret = cli(1, ...project, "set", "image", "credentials", "PRIVATE_MARKER", "--scope", "user");
  assert.match(secret, /credentials/);
  assert.doesNotMatch(secret, /PRIVATE_MARKER/);
  assert.equal(readFileSync(yaml, "utf8"), original);
});
