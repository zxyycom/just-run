import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, symlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { projectWorkspace } from "../support/workspace.ts";

test("只恢复生产依赖即可查询和分派；查询不要求安装器、pnpm 或执行器", async t => {
  const { path, file, home, put } = await projectWorkspace(t);
  await put("package.json", { private: true, type: "module" });
  const copies = new Map<string, string>();
  // 按 dependencies 递归复制，不借用开发链接或可选 peer。TS 源码留在 node_modules 外。
  async function copy(source: string) {
    const manifest = join(source, "package.json");
    const { name, dependencies } = JSON.parse(await readFile(manifest, "utf8"));
    if (copies.has(name)) return;
    const target = file("packages/" + copies.size);
    copies.set(name, target);
    await cp(source, target, { recursive: true, filter: item => basename(item) !== "node_modules" });
    for (const [id, ref] of Object.entries(dependencies ?? {})) {
      assert(typeof ref === "string");
      const dependency = ref.startsWith("link:") ? resolve(source, ref.slice(5))
        : dirname(createRequire(manifest).resolve(id + "/package.json"));
      await copy(dependency);
    }
  }
  await copy(resolve(import.meta.dirname, "../../plugins/launcher"));
  assert(!copies.has("@just-run/native-process"));
  const deferred = new Set(["@just-run/install", "@just-run/pnpm", "@just-run/execution", "@just-run/local",
    "@just-run/build", "@just-run/launcher"]);
  async function connect(later: boolean) {
    for (const [name, source] of copies) {
      if (deferred.has(name) !== later) continue;
      const link = file("node_modules/" + name);
      await mkdir(dirname(link), { recursive: true });
      await symlink(source, link, "junction");
    }
  }
  const run = (script: string) => execFileSync(process.execPath, [
    "--no-global-search-paths", "--input-type=module", "-e", 'import assert from "node:assert/strict";\n' + script,
  ], {
    cwd: path, timeout: 15_000, stdio: "pipe", windowsHide: true,
    env: { HOME: file("user"), USERPROFILE: file("user"), JR_HOME: home, SystemRoot: process.env.SystemRoot },
  });
  await put("jr.yaml", { plugins: { book: "./book.yaml" }, exports: { cli: { total: "book#cli/count" } } });
  await put("book.yaml", { name: "notes", exports: {
    cli: { "count <word>": { call: "./count.mjs" } }, actions: { size: "./missing.mjs" },
  } });
  await connect(false);
  run(`
    import { deps, show } from "@just-run/manager";
    assert.equal((await deps({ in: ".", alias: "book" })).name, "notes");
    const info = await show({ in: ".", from: "book", name: "count" });
    assert.equal(info.kind, "cli");
    assert.equal(info.name, "count");
    assert.equal((await show({ in: ".", from: "book", name: "size" })).name, "book.size");
  `);
  await connect(true);
  await put("count.mjs", "export default ({word}) => word.length;");
  run(`
    import { exec, invoke } from "@just-run/manager";
    import { runEnvironment } from "@just-run/launcher";
    const result = { stdout: "5\\n", stderr: "", exitCode: 0 };
    assert.deepEqual(await exec({ in: ".", from: "book", command: "count", args: ["notes"] }), result);
    assert.deepEqual(await invoke({ args: ["total", "notes"] }), result);
    assert.deepEqual(await runEnvironment(["total", "notes"], "nearest", assert.fail), result);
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
