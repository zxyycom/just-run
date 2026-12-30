import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createSettings } from "../../plugins/settings/index.ts";
import { object } from "../../plugins/contracts/model.ts";
import { validator } from "../../plugins/schema/schema.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import { commandTree } from "../../plugins/declarations/discovery.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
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

  // 参数和分派只需设置命令树；根清单接线、退出和标准流由真实启动验证。
  const project = await readAll(join(import.meta.dirname, "../../plugins/manager/settings.yaml"));
  const tree = await commandTree(project, "settings");
  async function run(status: number, ...args: string[]) {
    const result = await runStructuredCommand(tree, args);
    return output(status, result.exitCode, result.stdout, result.stderr);
  }
  function cli(status: number, args: string[], editor?: string) {
    const result = spawnSync(process.execPath, [sourceLauncher, "settings", ...args], {
      cwd: dir.path, encoding: "utf8", timeout: 15_000, windowsHide: true,
      env: {
        JR_INVOKED_AS: "global-jr", JR_HOME: dir.home, HOME: user, USERPROFILE: user,
        SystemRoot: process.env.SystemRoot, VISUAL: editor,
      },
    });
    if (result.error) throw result.error;
    return output(status, result.status, result.stdout, result.stderr);
  }
  return { ...dir, user, run, cli };
}

test("settings 写操作要求显式层，set 的共用示例给出 --scope", async t => {
  const { run } = await workspace(t);
  const examples = helpExamples(await run(0, "set", "--help=cli"));
  assert(examples.some(example => typeof example === "string"
    && example.includes("settings set ") && example.includes("--shared") && example.includes("--scope")));
  for (const args of [["init", "image"], ["edit", "image"], ["set", "image", "quality", "90"], ["unset", "image", "quality"]]) {
    assert.match(await run(2, ...args), /--scope/);
  }
  assert.match(await run(2, "set", "image", "quality", "--scope", "user"), /值/);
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
    settings,
    exports: { cli: { image: { call: "./unused.mjs" } } },
  });
  const project = ["--in", "provider"];
  const json = async (...args: string[]): Promise<unknown> => JSON.parse(await run(0, ...project, ...args));
  const schema = await json("schema", "image");
  const base = join(user, ".config/jr/settings/@fixture/image");
  const yaml = join(base, "settings.yaml");
  const schemaFile = join(base, "settings.schema.json");
  assert(!existsSync(base));
  assert.deepEqual(await json("init", "image", "--scope", "user"), { file: yaml, schemaFile });
  assert.deepEqual(JSON.parse(readFileSync(schemaFile, "utf8")), schema);
  assert.match(cli(1, ["edit", "image", ...project, "--scope", "user"]), /EDITOR/);

  const directory = file(".jr-settings/@fixture/image/settings.yaml");
  assert.deepEqual(await json("set", "image", "quality", "90", "--scope", "directory"), { file: directory });
  assert.deepEqual(await json("check", "image", "--scope", "directory"), { ok: true, scope: "directory", file: directory });
  assert.match(await run(1, "check", "image", ...project), /format/);
  assert.deepEqual(await json("set", "image", "format", "webp", "--scope", "user"), { file: yaml });

  const values = { format: "webp", quality: 90 };
  const expected = { values, sources: { format: "user", quality: "directory" } };
  assert.deepEqual(JSON.parse(cli(0, ["explain", "image", ...project])), expected);
  assert.deepEqual(await createSettings(settings).resolve(), expected);
  assert.match(await run(1, ...project, "get", "image", "--profile", "missing"), /profile/);

  const original = readFileSync(yaml, "utf8");
  const invalid = await run(1, ...project, "set", "image", "quality", "PRIVATE_MARKER", "--scope", "user");
  assert.match(invalid, /quality/);
  assert.doesNotMatch(invalid, /PRIVATE_MARKER/);
  assert.equal(readFileSync(yaml, "utf8"), original);
  const secret = cli(1, [...project, "set", "image", "credentials", "PRIVATE_MARKER", "--scope", "user"]);
  assert.match(secret, /credentials/);
  assert.doesNotMatch(secret, /PRIVATE_MARKER/);
  assert.equal(readFileSync(yaml, "utf8"), original);

  // 查看和校验引用不能依赖取值绑定存在或可解析。
  const reference = { from: "demo" };
  await put("user/.config/jr/settings/.providers.yaml", "providers: [invalid");
  await json("set", "image", "credentials", JSON.stringify(reference), "--scope", "user");
  assert.deepEqual(await json("get", "image"), { ...values, credentials: reference });
  assert.deepEqual(await json("check", "image"), { ok: true });
});

test("设置命令只预检内联动作，不需要全局绑定，目录层不能写入同一表达式", async t => {
  const { put, file, run } = await workspace(t);
  const settings = { id: "fixture", fields: { quality: { type: "integer", default: 80 } } };
  await put("provider/jr.yaml", { settings });
  const args = ["--in", "provider"];
  const write = ["set", "fixture", "quality", '{"$missing":32}', "--scope"];
  await run(0, ...args, ...write, "user");
  const requests = [{ file: file("user/.config/jr/settings/fixture/settings.yaml"), provides: ["quality"], load: "first" }];
  assert.deepEqual(JSON.parse(await run(0, ...args, "explain", "fixture")), {
    values: { quality: 80 }, sources: { quality: "default" }, requests,
  });
  assert.match(await run(1, ...args, ...write, "directory"), /quality/);
  assert(!existsSync(file(".jr-settings/fixture/settings.yaml")));
});

test("文件请求待取时 check 正常退出、get 失败；静态覆盖免执行，仅受信读取展开动作", async t => {
  const { put, file, run, cli } = await workspace(t);
  const settings = { id: "fixture", schema: { required: ["quality"], properties: { quality: { type: "integer" } } } };
  await put("provider/jr.yaml", { settings, exports: { actions: {
    compute: { module: "./compute.mjs", opaque: ["/business"] },
  } } });
  await put("home/jr.yaml", { plugins: { policy: "../provider/jr.yaml" } });
  await put("provider/compute.mjs", `import { writeFileSync } from "node:fs";
    writeFileSync(new URL("./loaded", import.meta.url), "");
    export default ({ image, business }) => ({ quality: image.width + image.height + business.tasks[0] });`);
  const base = "user/.config/jr/settings/fixture/settings";
  const yaml = file(base + ".yaml");
  const request = await put(base + ".jr/a.yaml", `provides: [quality]
load: each
defs: {base: {image: {width: 40, height: 30}}}
run:
  $policy.compute:
    $merge:
      - {$ref: '#/defs/base'}
      - image: {width: 60}
        business: {tasks: [2], $ref: '#/opaque-business-data'}
`);
  const target = ["fixture", "--in", "provider"];
  const requests = [{ file: request, provides: ["quality"], load: "each" }];
  assert.deepEqual(JSON.parse(cli(0, ["check", ...target])), { ok: false, requests });
  assert.match(cli(1, ["get", ...target]), /explain/);
  assert.deepEqual(JSON.parse(await run(0, "explain", ...target)), { values: {}, sources: {}, requests });
  assert.deepEqual(JSON.parse(await run(0, "check", ...target, "--scope", "user")),
    { ok: false, scope: "user", file: yaml, requests });

  await put(base + ".yaml", "quality: 75");
  assert.deepEqual(JSON.parse(await run(0, "get", ...target)), { quality: 75 });
  assert(!existsSync(file("provider/loaded")));
  await put(base + ".yaml", "{}");
  // 60 覆盖 40，保留 30，opaque 中的引用不展开。
  assert.deepEqual((await createSettings(settings).resolve()).values, { quality: 92 });
  assert(existsSync(file("provider/loaded")));
});

test("仅动作插件可管理共用值与专属覆盖，参数错误不回显", async t => {
  const { put, file, run, cli } = await workspace(t);
  const settings = { id: "fixture", fields: { python: { type: "string", shared: true }, private: "local" } };
  await put("provider/jr.yaml", { settings, exports: { actions: { run: "./unused.mjs" } } });
  const project = ["--in", "provider"];
  const json = async (...args: string[]): Promise<unknown> => JSON.parse(await run(0, ...project, ...args));
  const shared = file("user/.config/jr/settings/.shared.yaml");
  const schema = await json("schema", "--shared");
  assert(object(schema) && object(schema.properties));
  assert.deepEqual(Object.keys(schema.properties), ["python"]);
  assert(validator(schema, "共用设置", { warnings: false })!({ python: { $find: {} } }));
  assert.deepEqual(await json("set", "--shared", "--scope", "user", "python", "--", "-python"), { file: shared });
  assert.match(await run(2, ...project, "get", "--shared", "--profile", "named"), /--profile/);
  const error = cli(2, [...project, "set", "--shared", "python", "new", "--PRIVATE_MARKER", "--scope", "user"]);
  assert.doesNotMatch(error, /PRIVATE_MARKER/);
  assert.deepEqual(await json("get", "--shared"), { python: "-python" });

  await json("set", "fixture", "python", "/special", "--scope", "user");
  assert.deepEqual(await json("get", "fixture"), { python: "/special", private: "local" });
  assert.deepEqual(await json("unset", "fixture", "python", "--scope", "user"),
    { file: file("user/.config/jr/settings/fixture/settings.yaml"), changed: true });
  assert.deepEqual(await json("explain", "fixture"), {
    values: { python: "-python", private: "local" }, sources: { python: "shared:user", private: "default" },
  });
  assert.deepEqual(await json("unset", "--shared", "python", "--scope", "user"), { file: shared, changed: true });
  assert.deepEqual(await json("unset", "--shared", "python", "--scope", "user"), { file: shared, changed: false });
  if (process.platform !== "win32") {
    const editor = await put("fake editor", "#!/bin/sh\nprintf '%s\\n' 'python: /edited/python' > \"$1\"\n");
    await chmod(editor, 0o700);
    const edited = JSON.parse(cli(0, ["edit", "--shared", "--scope", "user", ...project], editor));
    assert.deepEqual(edited, { file: shared, changed: true });
    assert.deepEqual(await json("get", "fixture"), { python: "/edited/python", private: "local" });
  }
});

test("管理拒绝歧义标识和挂载名，不覆盖已有设置或创建新文件", async t => {
  const { put, file, run } = await workspace(t);
  const a = await put("a/jr.yaml", { settings: { id: "same", fields: { value: "a" } } });
  const b = await put("b/jr.yaml", { settings: { id: "same", fields: { value: "b" } } });
  await put("c/jr.yaml", { settings: { id: "other", fields: { value: "c" } } });
  await put("app/jr.yaml", { plugins: { a: "../a/jr.yaml", b: "../b/jr.yaml" } });
  const rows: unknown = JSON.parse(await run(0, "--in", "app", "list"));
  assert(Array.isArray(rows));
  assert.deepEqual(new Set(rows), new Set([
    { id: "same", version: "local", names: ["a"], source: a },
    { id: "same", version: "local", names: ["b"], source: b },
  ]));
  const set = (name: string) => run(1, "--in", "app", "set", name, "value", "changed", "--scope", "user");
  assert.match(await set("a"), /同一 settings.id/);
  assert(!existsSync(file("user/.config/jr/settings")));
  const target = await put("user/.config/jr/settings/same/settings.yaml", "value: original\n");
  assert.match(await set("same"), /不唯一/);
  assert.equal(readFileSync(target, "utf8"), "value: original\n");

  // 依赖别名本身也可能与另一个提供方的稳定标识相同。
  await put("app/jr.yaml", { plugins: { a: "../a/jr.yaml", same: "../c/jr.yaml" } });
  assert.match(await set("same"), /不唯一/);
  assert.equal(readFileSync(target, "utf8"), "value: original\n");
  assert(!existsSync(file("user/.config/jr/settings/other")));
});

test("设置管理命令可以独立改挂、查看帮助并管理设置", async t => {
  const { put } = await workspace(t);
  const app = await put("app/jr.yaml", {
    settings: { id: "mount-fixture", fields: { quality: 80 } },
    plugins: { source: join(import.meta.dirname, "../../plugins/manager/settings.yaml") },
    exports: { cli: { config: "source#cli/settings" } },
  });
  const tree = await commandTree(await readAll(app), "config");
  const run = async (...args: string[]) => {
    const result = await runStructuredCommand(tree, args);
    return output(0, result.exitCode, result.stdout, result.stderr);
  };
  assert.match(await run("--help"), /\bset\b/);
  await run("set", "mount-fixture", "quality", "81", "--scope", "directory", "--in", "app");
  assert.deepEqual(JSON.parse(await run("get", "mount-fixture", "--in", "app")), { quality: 81 });
});
