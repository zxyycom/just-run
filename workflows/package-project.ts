// node workflows/package-project.ts
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { projectRef } from "../src/install-release.ts";
import { resolvePackage, resolvePackageProject } from "../src/package-project.ts";
import { listProject, loadProject, runStructuredCommand } from "../src/project.ts";
import { expand } from "../src/request.ts";
import { createRuntime } from "../src/runtime.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-package-"));
const path = (name: string) => join(lab.path, name);
process.env.JR_HOME = path("home");
async function put(name: string, text: string) {
  const file = path(name);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}

const name = "@lab/stamp";
const suite = await put("suite/jr.yaml", "plugins: {lib: {package: '@lab/stamp'}}");
const store = "node_modules/.pnpm/stamp/node_modules";
const pkg = store + "/" + name;
const provider = await put(pkg + "/jr.yaml", `defaultAction: route
exports:
  actions:
    route: ./act.mjs#route
    unused: ./missing.mjs
`);
await put(pkg + "/act.mjs", 'export const route = ({text}) => "stamp:" + text;');
await put(pkg + "/package.json", '{"name":"@lab/stamp","exports":{},"dependencies":{"counter":"1"}}');
await put("node_modules/@lab/stamp/package.json", '{"name":"@lab/stamp"}');
await put("node_modules/@lab/stamp/jr.yaml", "plugins: {}");
await put("suite/package.json", '{"dependencies":{"@lab/stamp":"1"}}');
await assert.rejects(resolvePackageProject(suite, name), /未安装/);
await mkdir(path("suite/node_modules/@lab"), { recursive: true });
await symlink(path(pkg), path("suite/node_modules/@lab/stamp"), "junction");
assert.equal((await resolvePackageProject(suite, name)).file, await realpath(provider));
await put("suite/package.json", '{"dependencies":{"other":"1"}}');
await assert.rejects(listProject(suite), /package\.json.*直接依赖.*@lab\/stamp/);
await put("suite/package.json", '{"peerDependencies":{"@lab/stamp":"1"}}');
await assert.rejects(listProject(suite, "lib@1.0.0"), /pnpm.*--version/);
for (const spec of [{ package: "../stamp" }, { package: "@lab/.." }, { package: name, version: "1" }]) {
  assert.throws(() => projectRef(spec, "plugins.lib", true), /plugins\.lib.*package/);
}
assert.throws(() => projectRef({ package: name }, "plugins.lib", false), /发行依赖/);

// 目标裁剪必须深入别名而不导入 unused；源码和包只换一处声明。
const app = await put("app/jr.yaml", `plugins: {suite: ../suite/jr.yaml}
exports:
  cli:
    review:
      commands:
        check <text>: $suite.lib
        named <path>: {call: $suite.lib.route, input: file}
`);
const input = await put("input.json", '{"text":"file"}');
for (const ref of ["../" + pkg + "/jr.yaml", "{package: '@lab/stamp'}"]) {
  await put("suite/jr.yaml", "plugins: {lib: " + ref + "}");
  const [review] = await listProject(app);
  assert(review.kind === "cli" && review.tree);
  assert.deepEqual(await runStructuredCommand(review, ["check", "ok"]), { stdout: "stamp:ok", stderr: "", exitCode: 0 });
  assert.deepEqual(await runStructuredCommand(review, ["named", input]), { stdout: "stamp:file", stderr: "", exitCode: 0 });
}

// 只有读入文件后才能确定 slot 和 callback 的目标；无需加载相邻的 unused。
const send = await put("sender/jr.yaml", `plugins:
  wrap: {module: ./send.mjs#wrap, slots: [/text], callbacks: {/via: {schema: {type: string}}}}
  read: {module: ./send.mjs#read, readOnly: true}
  send: ./send.mjs#send
  unused: ./missing.mjs
exports:
  cli:
    deliver <path>: {input: file, call: $wrap}
`);
await put("sender/send.mjs", `
  export const wrap = async ({text, via}, ctx) => ctx.call(via, await ctx.get(text));
  export const read = s => s.toUpperCase();
  export const send = s => "sent:" + s;
`);
const [deliver] = await listProject(send);
assert(deliver.kind === "cli");
const data = await put("message.yaml", "text: {$read: hello}\nvia: {$send: {}}");
assert.deepEqual(await runStructuredCommand(deliver, [data]), { stdout: "sent:HELLO", stderr: "", exitCode: 0 });
await put("suite/jr.yaml", "plugins: {lib: {package: '@lab/stamp'}}\nexports: {actions: {lib: ./other.mjs}}");
await assert.rejects(listProject(suite), /冲突.*lib/);
await put(pkg + "/jr.yaml", "defaultAction: hidden\nplugins: {hidden: ./act.mjs}\nexports: {actions: {}}");
await assert.rejects(listProject(provider), /defaultAction.*hidden/);

// 虚拟仓内依赖与提供方同级。默认组合仍应在提供方的私有运行表中查找计数器。
const counter = store + "/counter";
await put(counter + "/package.json", '{"name":"other"}');
await assert.rejects(resolvePackage(provider, "counter"), /包名.*counter/);
await put(counter + "/package.json", '{"name":"counter"}');
assert.equal((await resolvePackage(provider, "counter")).root, await realpath(path(counter)));
await assert.rejects(resolvePackageProject(provider, "counter"), /jr\.yaml/);
await put(counter + "/jr.yaml", "exports: {actions: {count: ./counter.mjs}}");
await put(counter + "/counter.mjs", "let n = 0; export const key = x => x; export default () => ++n;");
await put(pkg + "/jr.yaml", `defaultAction: route
plugins: {private: {package: counter}}
exports: {actions: {route: ./route.yaml}}
`);
await put(pkg + "/route.yaml", "run: {$private.count: same}");
await put("suite/jr.yaml", "defaultAction: lib\nplugins: {lib: {package: '@lab/stamp'}}");
await put("app/jr.yaml", "plugins: {left: ../suite/jr.yaml, right: ../suite/jr.yaml}");
const { registry } = await loadProject(app);
assert(!registry.has("left.lib.private.count"));
assert(!(await loadProject(provider)).registry.has("private"), "没有 defaultAction 时不能自动选择唯一动作");
const tasks = ["left", "left.lib", "left.lib.route", "right"].map(id => ({ id, run: { ["$" + id]: {} } }));
const [a, b, c, d] = await createRuntime(registry).run(expand({ tasks }, registry), "alias");
assert.equal(a.result, b.result);
assert.equal(a.result, c.result);
assert.deepEqual(new Set([a.result, d.result]), new Set([1, 2]));
console.log("直接依赖、作用域包、嵌套默认动作、裁剪、重名和组合实例隔离通过");
