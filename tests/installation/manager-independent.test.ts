import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

async function consumer(t: TestContext, entry: "capabilities" | "manager" | "launcher") {
  const { path, file, home, put } = await projectWorkspace(t);
  const app = file("app");
  await put("app/package.json", { private: true, type: "module" });
  const copies = new Map<string, string>();
  const peers: { target: string; id: string; optional: boolean }[] = [];
  async function link(target: string, id: string) {
    const source = copies.get(id);
    assert(source, "缺少生产依赖：" + id);
    const location = join(target, "node_modules", id);
    await mkdir(dirname(location), { recursive: true });
    await symlink(source, location, "junction");
  }
  // 每包只连自己的声明，不能从使用方或兄弟包借用未声明的依赖。
  async function copy(source: string, name: string) {
    if (copies.has(name)) return;
    const manifest = join(source, "package.json");
    const pkg = JSON.parse(await readFile(manifest, "utf8"));
    assert.equal(pkg.name, name);
    const target = file("packages/" + copies.size);
    copies.set(name, target);
    await cp(source, target, { recursive: true, filter: item => basename(item) !== "node_modules" });
    // JR 的 optionalDependencies 也会默认安装；第三方包只复制必装依赖。
    const dependencies = name.startsWith("@just-run/") ? { ...pkg.dependencies, ...pkg.optionalDependencies } : pkg.dependencies;
    for (const [id, ref] of Object.entries(dependencies ?? {})) {
      assert(typeof ref === "string");
      const dependency = ref.startsWith("link:") ? resolve(source, ref.slice(5))
        : dirname(createRequire(manifest).resolve(id + "/package.json"));
      await copy(dependency, id);
      await link(target, id);
    }
    for (const id of Object.keys(pkg.peerDependencies ?? {})) {
      peers.push({ target, id, optional: pkg.peerDependenciesMeta?.[id]?.optional === true });
    }
  }
  await copy(resolve(import.meta.dirname, "../../plugins", entry), "@just-run/" + entry);
  for (const { target, id, optional } of peers) {
    if (!optional || copies.has(id)) await link(target, id);
  }
  await link(app, "@just-run/" + entry);
  if (entry === "launcher") await link(app, "@just-run/manager");
  assert(!copies.has("@just-run/native-process"));
  const run = (script: string) => execFileSync(process.execPath, [
    "--no-global-search-paths", "--input-type=module", "-e", 'import assert from "node:assert/strict";\n' + script,
  ], {
    cwd: app, timeout: 15_000, stdio: "pipe", windowsHide: true,
    env: { HOME: file("user"), USERPROFILE: file("user"), JR_HOME: home, TMPDIR: path, SystemRoot: process.env.SystemRoot },
  });
  if (entry !== "capabilities") await put("app/book.yaml", { name: "notes", exports: {
    cli: { "count <word>": { call: "./count.mjs" }, repeat: "./repeat.mjs" },
    actions: { size: "./count.mjs", broken: { module: "./count.mjs", schema: "./missing.json" } },
  } });
  return { copies, put, run };
}

test("只装 capabilities 生产依赖即可按包名匹配，无需动作模型、Manager、项目发现或 Schema", async t => {
  const { copies, run } = await consumer(t, "capabilities");
  for (const name of ["manager", "declarations", "sources", "schema", "execution"]) {
    assert(!copies.has("@just-run/" + name), "匹配不应安装 " + name);
  }
  run(`
    import { createRequire, registerHooks } from "node:module";
    import { pathToFileURL } from "node:url";
    const fromMatcher = createRequire(import.meta.resolve("@just-run/capabilities"));
    const model = pathToFileURL(fromMatcher.resolve("@just-run/contracts")).href;
    registerHooks({ load(url, context, next) {
      assert.notEqual(url, model, "匹配不应加载动作模型");
      return next(url, context);
    } });
    const { match, capabilityMatcher } = await import("@just-run/capabilities");
    const groups = { large: { images: { max: 6 } } };
    assert.equal(match({ groups, match: { images: 6 } }).status, "match");
    const check = capabilityMatcher({ images: 7 });
    assert.equal(check(groups).status, "miss");
    assert.equal(check({}).status, "unknown");
  `);
});

test("manager 生产闭包可查询和分派独立脚本；结构化命令和写入才要求对应的 peer", async t => {
  const { copies, put, run } = await consumer(t, "manager");
  for (const name of ["build", "install", "local", "settings", "execution", "pnpm", "launcher"]) {
    assert(!copies.has("@just-run/" + name), "查询不应安装 " + name);
  }
  assert(!copies.has("typescript"));
  await put("app/jr.yaml", { plugins: { book: "./book.yaml" } });
  await put("app/count.mjs", 'throw new Error("查询不应加载实现");');
  await put("app/repeat.mjs", "process.exitCode = process.argv[2] === 'two words' ? 23 : 1;");
  run(`
    import { deps, exec, inspect, remove, search, show } from "@just-run/manager";
    assert.equal((await deps({ in: ".", alias: "book" })).name, "notes");
    assert.deepEqual((await inspect({ in: "." })).plugins, { book: "./book.yaml" });
    const book = { in: ".", from: "book" };
    assert.deepEqual((await show(book)).map(item => item.name), ["size", "broken", "count", "repeat"]);
    assert.deepEqual((await search({ ...book, kind: "action" })).map(item => item.name), ["size", "broken"]);
    await assert.rejects(show({ ...book, name: "broken" }), /missing.json/);
    const info = await show({ in: ".", from: "book", name: "count" });
    assert.equal(info.kind, "cli");
    assert.equal(info.name, "count");
    assert.equal((await show({ in: ".", from: "book", name: "size" })).name, "book.size");
    const script = await exec({ in: ".", from: "book", command: "repeat", args: ["two words"] });
    assert.deepEqual(script, { stdout: "", stderr: "", exitCode: 23 });
    const missing = await exec({ in: ".", from: "book", command: "count", args: ["notes"] });
    assert.equal(missing.exitCode, 1);
    assert.match(missing.stderr, /@just-run\\/local/);
    await assert.rejects(remove({ in: ".", target: "book" }), /@just-run\\/install/);
  `);
});

test("launcher 生产闭包为 manager 提供分派、作者命令、设置和安装管理", async t => {
  const { copies, put, run } = await consumer(t, "launcher");
  await put("app/jr.yaml", {
    plugins: {
      book: "./book.yaml", config: join(copies.get("@just-run/manager")!, "settings.yaml"),
      unused: { module: "./other.mjs", schema: "./missing.yaml#/input" },
    },
    exports: { cli: { total: "book#cli/count" } }, commands: { audit: "./audit.yaml" },
  });
  await put("app/audit.yaml", "run: {$book.size: {word: notes}}");
  await put("app/count.mjs", "export default ({word}) => word.length;");
  await put("app/other/jr.yaml", { plugins: { book: "../book.yaml" } });
  run(`
    import { deps, exec, invoke, remove } from "@just-run/manager";
    import { runEnvironment } from "@just-run/launcher";
    const result = { stdout: "5\\n", stderr: "", exitCode: 0 };
    assert.deepEqual(await exec({ in: ".", from: "book", command: "count", args: ["notes"] }), result);
    assert.deepEqual(await invoke({ args: ["total", "notes"] }), result);
    assert.deepEqual(await runEnvironment(["total", "notes"], "nearest", assert.fail), result);
    assert.deepEqual(await runEnvironment(["audit"], "nearest", assert.fail), result);
    assert.deepEqual(await exec({ in: ".", from: "config", command: "settings", args: ["list"] }),
      { stdout: "[]\\n", stderr: "", exitCode: 0 });
    await remove({ in: "other", target: "book" });
    assert.deepEqual(await deps({ in: "other" }), []);
  `);
});

test("原生失败保留退出码和 JSON 诊断，普通错误即使同名同字段也不透传", async t => {
  const { file, put } = await projectWorkspace(t);
  const { run } = await import("../../plugins/local/index.ts");
  const probe = await put("probe.mjs", 'if (process.argv[2]) console.log("false"); process.exitCode = 7;');
  await put("jr.yaml", { plugins: { probe: { native: process.execPath, args: [probe] }, other: "./other.mjs" } });
  await put("other.mjs", `class NativeExit extends Error {}
  export default () => {
    throw Object.assign(new NativeExit("$probe：原生命令退出码 7"), {name: "NativeExit", exitCode: 7, output: false});
  };`);
  const call = async (request: unknown) => run({ in: file("."), target: await put("request.json", { run: request }) });
  const stderr = "Just Run 失败：$probe：原生命令退出码 7\n";
  assert.deepEqual(await call({ $probe: ["json"] }), { stdout: "", stderr: "false\n", exitCode: 7 });
  assert.deepEqual(await call({ $probe: [] }), { stdout: "", stderr, exitCode: 7 });
  assert.deepEqual(await call({ $other: [] }), { stdout: "", stderr, exitCode: 1 });
});
