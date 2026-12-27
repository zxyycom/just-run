import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, cp, mkdir, readFile, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { callAction } from "../../plugins/actions/index.ts";
import { actionFields, findAction, parseAction, readActions } from "../../plugins/actions/read.ts";
import { projectWorkspace } from "../support/workspace.ts";

const root = resolve(import.meta.dirname, "../..");
const observedModule = [
  'import { writeFileSync } from "node:fs";',
  'writeFileSync(new URL("loaded", import.meta.url), "yes");',
  'export default () => 1;',
].join("\n");

async function link(directory: string, name: string, target: string) {
  const path = join(directory, "node_modules", name);
  await mkdir(dirname(path), { recursive: true });
  await symlink(target, path, "junction");
}

// 不带开发树里的 node_modules。JR 源码只按声明连接副本，ajv、yaml 及其生产依赖从本机复制。
async function copyPackage(source: string, destination: string) {
  await cp(source, destination, { recursive: true, filter: path => basename(path) !== "node_modules" });
  const file = join(source, "package.json");
  const { dependencies } = JSON.parse(await readFile(file, "utf8"));
  for (const [name, spec] of Object.entries(dependencies ?? {})) {
    if (name.startsWith("@just-run/")) {
      assert.ok(["@just-run/contracts", "@just-run/dsl", "@just-run/schema"].includes(name), "非必要运行依赖：" + name);
      assert.equal(spec, "link:../" + basename(name));
      await link(destination, name, resolve(destination, "..", basename(name)));
    } else {
      const dependency = createRequire(file).resolve(name + "/package.json");
      await copyPackage(dirname(dependency), join(destination, "node_modules", name));
    }
  }
}

test("仓库外按包查笔记动作；补上执行器和原函数即可调用，不需要 CLI、Project、Runtime 或内核", async t => {
  const { file, put, home } = await projectWorkspace(t);
  const add = (name: string) => copyPackage(join(root, "plugins", name), file(name));
  for (const name of ["contracts", "schema", "dsl", "actions"]) await add(name);
  await put("reader/package.json", { private: true, type: "module" });
  await link(file("reader"), "@just-run/actions", file("actions"));
  const notebook = join(root, "examples/command-tree");
  await mkdir(file("notes"));
  await copyFile(join(notebook, "jr.yaml"), file("notes/jr.yaml"));
  const run = (script: string) => execFileSync(process.execPath, ["--no-global-search-paths", "--input-type=module", "-e",
    'import assert from "node:assert/strict"; const file = "../notes/jr.yaml";\n' + script], {
    cwd: file("reader"), env: { HOME: file("user"), USERPROFILE: file("user"), JR_HOME: home, SystemRoot: process.env.SystemRoot },
    timeout: 15_000, windowsHide: true, stdio: "pipe",
  });
  run(`
    import { readActions, findAction } from "@just-run/actions/read";
    import { bindModule } from "@just-run/actions/bind";
    const declarations = await readActions(file);
    assert.deepEqual(Object.keys(declarations.actions).sort(), ["bracket", "count", "transform", "upper"]);
    const count = findAction(declarations, "count");
    assert.equal(count.module, "./text.mjs#count");
    assert.equal(count.version, "1.0.0");
    assert.equal(count.schema.properties.text.minLength, 1);
    assert.deepEqual(count.spec.examples[1], { text: "  Notes  " });
    assert.equal(findAction(declarations, "missing"), undefined);
    const api = { default() {}, count() {}, key() {}, resume() {}, cancel() {} };
    const bind = member => bindModule(api, { path: "./example.mjs", member }, "test", { version: "local" });
    const { plugin } = bind();
    for (const name of ["default", "key", "resume", "cancel"]) assert.equal(plugin[name], api[name]);
    assert.deepEqual(bind("count").plugin, { default: api.count });
    await assert.rejects(async () => (await import("@just-run/actions")).callAction(file, "count", { text: "ok" }),
      /@just-run\\/execution/);
  `);
  await add("execution");
  await link(file("actions"), "@just-run/execution", file("execution"));
  await copyFile(join(notebook, "text.mjs"), file("notes/text.mjs"));
  run(`
    import { callAction } from "@just-run/actions";
    const text = "  Notes  ";
    assert.equal(await callAction(file, "count", { text }), 5);
    assert.equal((await import("../notes/text.mjs")).count({ text: "" }), 0);
    await assert.rejects(callAction(file, "count", { text: "" }), /#\\/text.*schema/);
    const transform = via => callAction(file, "transform", { text, via });
    assert.equal(await transform({ $upper: {} }), "NOTES");
    assert.equal(await transform({ $bracket: {} }), "(Notes)");
    await assert.rejects(transform({ $upper: "no" }), /via.*空对象/);
    await assert.rejects(transform({ $missing: {} }), /missing.*未绑定/);
  `);
});

test("动作只展开自己的字段；按名读外置契约，按声明片段定位模块", async t => {
  const { file, put } = await projectWorkspace(t);
  const manifest = await put("jr.yaml", {
    defaultAction: "absent", plugins: { private: "./absent.mjs" },
    exports: { cli: { bad: "$/defs/absent" }, actions: {
      read: "./parts/actions.json#/read", invalid: { module: "./unused.mjs", schema: { type: "invalid" } },
    } },
  });
  await put("parts/actions.json", { read: { module: "./read.mjs", schema: "./input.json", resultSchema: { type: "number" } } });
  await put("parts/input.json", { type: "string" });
  const { declarations, fields } = await actionFields(manifest, undefined, ["defaultAction"]);
  assert.equal(fields.defaultAction, "absent");
  assert.equal(findAction(declarations, "private"), undefined);
  assert.equal(parseAction(declarations, "private", "plugins").module, "./absent.mjs");
  assert.deepEqual(findAction(declarations, "read")?.schema, { type: "string" });
  assert.equal(parseAction(declarations, "invalid", "exports.actions").name, "invalid");
  assert.throws(() => findAction(declarations, "invalid"), /invalid.*schema.*编译失败/);
  await assert.rejects(callAction(manifest, "read", "test"), /read.*无法加载模块/);
  await put("parts/read.mjs", 'export default s => s === "bad" ? s : s.length;');
  assert.equal(await callAction(manifest, "read", "test"), 4);
  await assert.rejects(callAction(manifest, "read", "bad"), /resultSchema/);
  const mixed = await readActions(file("bad.yaml"), { exports: { actions: { read: "$/defs/missing", ok: "./ok.mjs" } } });
  assert.deepEqual(Object.keys(mixed.actions), ["read", "ok"]);
  assert.equal(findAction(mixed, "ok")?.module, "./ok.mjs");
  assert.throws(() => findAction(mixed, "read"), /引用不存在/);
});

test("ctx.call 在拿到实参后沿目标槽位补绑；只加载选中的模块，保留回调和只读校验", async t => {
  const { put } = await projectWorkspace(t);
  const loaded = await put("loaded", "");
  await put("unused.mjs", observedModule);
  await put("route.mjs", 'export default (input, ctx) => ctx.call(input.via, { value: { $step: "hi" } });');
  await put("steps.mjs", [
    "export const take = ({value}, ctx) => ctx.get(value);",
    "export const upper = s => s.toUpperCase();",
    "export const other = () => 0;",
  ].join("\n"));
  const route = { module: "./route.mjs", callbacks: { "/via": { resultSchema: { type: "string" } } } };
  const manifest = (readOnly: boolean) => put("jr.yaml", {
    exports: { actions: { route, absent: "./missing.mjs", wrong: "./steps.mjs#missing", unused: "./unused.mjs" } },
    plugins: { take: { module: "./steps.mjs#take", slots: ["/value"] }, step: { module: "./steps.mjs#upper", readOnly },
      other: "./steps.mjs#other" },
  });
  const file = await manifest(true);
  const take = () => callAction(file, "route", { via: { $take: {} } });
  assert.equal(await take(), "HI");
  await assert.rejects(callAction(file, "route", { via: { $other: {} } }), /回调返回.*resultSchema/);
  await assert.rejects(callAction(file, "wrong", null), /未导出函数 missing/);
  await assert.rejects(callAction(file, "absent", null), /无法加载模块.*missing/);
  await manifest(false);
  await assert.rejects(take(), /只读/);
  assert.equal(await readFile(loaded, "utf8"), "");
  assert.equal(await callAction(file, "unused", null), 1);
  assert.equal(await readFile(loaded, "utf8"), "yes");
});

test("不能为同名、跨来源、托管、授权或调度目标加载本地替代实现", async t => {
  const { put, file } = await projectWorkspace(t);
  const module = "./side.mjs";
  await put("side.mjs", observedModule);
  const actions = { count: module, "book.count": module, hosted: { module, hosted: true },
    guarded: { module, hints: {}, permissions: ["write"] }, route: { module, callbacks: { "/via": {} } } };
  async function reject(extra: object, name: string, expected: RegExp) {
    const path = await put("jr.yaml", { $merge: [{ exports: { actions } }, extra] });
    await assert.rejects(callAction(path, name, { via: { $count: {} } }), expected);
  }
  await reject({ plugins: { count: module } }, "count", /冲突 count/);
  await reject({ plugins: { book: { package: "book" } } }, "book.count", /解析依赖/);
  await reject({ plugins: { book: { release: "book", module } } }, "book.count", /解析依赖/);
  await reject({ plugins: { book: { release: "book", module } } }, "book", /plugins\.book\.release/);
  await reject({ deployment: { count: { action: "remote" } } }, "route", /deployment\.count/);
  await reject({}, "hosted", /托管/);
  await reject({}, "guarded", /exports\.actions\.guarded\.permissions/);
  await reject({ exports: { actions: { count: { module, scheduler: false } } } }, "route", /exports\.actions\.count\.scheduler/);
  await reject({ auth: {} }, "count", /auth/);
  await reject({ limits: { cpu: 1 } }, "count", /limits.*调度器/);
  await reject({ exports: { actions: { count: { module, uses: {} } } } }, "count", /uses.*调度器/);
  await reject({ schedule: {} }, "count", /schedule/);
  await assert.rejects(readFile(file("loaded")), { code: "ENOENT" });
  assert.equal(await callAction(await put("jr.yaml", { exports: { actions } }), "count", null), 1);
  assert.equal(await readFile(file("loaded"), "utf8"), "yes");
});
