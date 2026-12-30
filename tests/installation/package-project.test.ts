import assert from "node:assert/strict";
import { mkdir, realpath, rename, symlink } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { planPackage } from "../../plugins/install/package.ts";
import { manifestState } from "../../plugins/install/state.ts";
import { dependencyRef } from "../../plugins/sources/references.ts";
import { resolvePackage, resolvePackageManifest } from "../../plugins/sources/packages.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { expand } from "../../plugins/dsl/request.ts";
import { createRuntime } from "../../plugins/execution/runtime.ts";
import { projectWorkspace } from "../support/workspace.ts";

const name = "@lab/stamp";
const store = "node_modules/.pnpm/stamp/node_modules";
const pkg = store + "/" + name;
const plugins = { lib: { package: name } };
const stamp = { defaultAction: "route", exports: { actions: {
  read: "./act.mjs#read", route: "./act.mjs#route", unused: "./missing.mjs",
} } };

async function packages(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  await put(pkg + "/package.json", { name, exports: {}, dependencies: { counter: "1" } });
  await put("suite/package.json", { dependencies: { [name]: "1" } });
  async function install() {
    await mkdir(file("suite/node_modules/@lab"), { recursive: true });
    await symlink(file(pkg), file("suite/node_modules/@lab/stamp"), "junction");
  }
  return { put, install };
}

test("作用域包只接受使用方直接声明且实际安装的依赖，不借用上级同名包", async t => {
  const { put, install } = await packages(t);
  const suite = await put("suite/jr.yaml", { plugins });
  const provider = await put(pkg + "/jr.yaml", stamp);
  await put("node_modules/@lab/stamp/package.json", { name });
  await put("node_modules/@lab/stamp/jr.yaml", "plugins: {}");
  await assert.rejects(resolvePackageManifest(suite, name), /未安装/);
  await install();
  assert.equal((await resolvePackageManifest(suite, name)).file, await realpath(provider));
  await put("suite/package.json", { dependencies: { other: "1" } });
  await assert.rejects(queryEntries({ from: "lib", name: "route" }, suite), /package\.json.*直接依赖.*@lab\/stamp/);
  await put("suite/package.json", { peerDependencies: { [name]: "1" } });
  await assert.rejects(loadActions(suite, { target: "lib.route", version: "lib@1.0.0" }), /pnpm.*--version/);
});

test("本地包的无关元数据不影响 add 识别已有绑定和安装前后的版本", async t => {
  const { file, put } = await projectWorkspace(t);
  const original = "plugins: {lib: {package: '@lab/stamp'}}";
  const suite = await put("suite/jr.yaml", original);
  await put("suite/package.json", { dependencies: { [name]: "1" } });
  const state = await manifestState(suite, original);
  // 新来源和已安装的包不是同一目录，不能用 add 目标的版本冒充旧版本。
  const current = "suite/node_modules/" + name;
  const metadata = "x".repeat(1024 * 1024);
  await put(current + "/package.json", { name, version: "1.0.0", metadata });
  await put(current + "/jr.yaml", {});
  await put(pkg + "/package.json", { name, version: "2.0.0", metadata });
  await put(pkg + "/jr.yaml", {});
  const plan = await planPackage(suite, state, {}, "add", { target: file(pkg) });
  assert(plan);

  await rename(file(current), file("old"));
  await symlink(file(pkg), file(current), "junction");
  await put("suite/package.json", { dependencies: { [name]: "link:../" + pkg } });
  assert.deepEqual(await plan.apply(), [{ name, alias: "lib", previousVersion: "1.0.0", version: "2.0.0" }]);
  assert.equal((await state.render()).next, original);
});

test("重读间接数据引用时允许业务版本更新，但不能改动未选绑定的配置", async t => {
  const { file, put } = await projectWorkspace(t);
  const original = "$ref: ./fields.yaml\n";
  await put("fields.yaml", {
    version: "./package.json#/version",
    plugins: { local: { module: "./local.mjs", schema: "./package.json#/input" } },
  });
  await put("package.json", { version: "1.0.0", input: { type: "string" } });
  const state = await manifestState(file("jr.yaml"), original);
  assert.equal(state.doc.version, "1.0.0");
  await put("package.json", { version: "2.0.0", input: { type: "string" } });
  const { next, definition } = await state.render({ refreshData: true });
  assert.equal(next, original);
  assert.equal(definition.version, "2.0.0");
  await put("package.json", { version: "2.0.0", input: { type: "string" }, metadata: "x".repeat(1024 * 1024) });
  await assert.rejects(state.render({ refreshData: true }), /package\.json.*超限/);
  await put("package.json", { version: "2.0.0", input: { type: "number" } });
  await assert.rejects(state.render({ refreshData: true }), /plugins\.local.*影响其他依赖/);
});

test("包绑定在 package 字段校验包名，不接受 JR 选版或写入发行依赖", () => {
  // 作用域也计入 214 字符；段内的点和设备名前缀本身合法。
  const longest = "@lab/".padEnd(214, "a");
  const bind = (value: unknown) => dependencyRef({ package: value }, "plugins.lib", true);
  for (const value of ["stamp", "@lab.dev/console.txt", longest]) {
    assert.deepEqual(bind(value), { package: value });
  }
  for (const value of [
    42, "../stamp", "lab/stamp", "@lab/..", "stamp@1", ".hidden", "trailing.", "@lab./stamp", "@lab/CON.txt", longest + "a",
  ]) {
    assert.throws(() => bind(value), /plugins\.lib\.package/, String(value));
  }
  assert.throws(() => dependencyRef({ package: name, version: "1" }, "plugins.lib", true), /plugins\.lib.*package/);
  assert.throws(() => dependencyRef({ package: name }, "plugins.lib", false), /发行依赖/);
});

test("挂载从源码切到包仍可调用默认动作，包的具名命令也不加载无关模块", async t => {
  const { put, install } = await packages(t);
  await put(pkg + "/jr.yaml", stamp);
  await install();
  await put(pkg + "/act.mjs", `export const route = ({text}) => "stamp:" + text;
export const read = ({text}) => "read:" + text;
`);
  const app = await put("app/jr.yaml", {
    plugins: { suite: "../suite/jr.yaml" }, exports: { cli: { review: "suite#cli/review" } },
  });
  async function mount(lib: string | { package: string }) {
    await put("suite/jr.yaml", { plugins: { lib }, exports: { cli: {
      review: { commands: { "check <text>": "$lib", "named <text>": "$lib.read" } },
    } } });
    const [review] = await listEntries(app);
    assert(review.kind === "cli" && review.tree);
    return review;
  }
  const expected = { stdout: "stamp:ok", stderr: "", exitCode: 0 };
  const source = await mount("../" + pkg + "/jr.yaml");
  assert.deepEqual(await runStructuredCommand(source, ["check", "ok"]), expected);
  const installed = await mount(plugins.lib);
  assert.deepEqual(await runStructuredCommand(installed, ["check", "ok"]), expected);
  const named = await runStructuredCommand(installed, ["named", "file.json"]);
  assert.deepEqual(named, { stdout: "read:file.json", stderr: "", exitCode: 0 });
});

test("默认动作不能与本地动作重名，也不能指向未导出的绑定", async t => {
  const { put, install } = await packages(t);
  const provider = await put(pkg + "/jr.yaml", stamp);
  await install();
  const suite = await put("suite/jr.yaml", { plugins, exports: { actions: { lib: "./other.mjs" } } });
  await assert.rejects(listEntries(suite), /冲突.*lib/);
  await put(pkg + "/jr.yaml", { defaultAction: "hidden", plugins: { hidden: "./act.mjs" } });
  await assert.rejects(listEntries(provider), /defaultAction.*hidden.*公开动作/);
});

test("虚拟仓内按提供方查包，验证包名；普通 Node 包不能冒充 JR 项目", async t => {
  const { file, put } = await projectWorkspace(t);
  const provider = await put(pkg + "/jr.yaml", {});
  await put(pkg + "/package.json", { name, dependencies: { counter: "1" } });
  const counter = store + "/counter";
  await put(counter + "/package.json", { name: "other" });
  await assert.rejects(resolvePackage(provider, "counter"), /包名.*counter/);
  await put(counter + "/package.json", { name: "counter" });
  assert.equal((await resolvePackage(provider, "counter")).root, await realpath(file(counter)));
  await assert.rejects(resolvePackageManifest(provider, "counter"), /jr\.yaml/);
});

test("嵌套默认组合使用私有运行表，同一挂载下别名共享，不同挂载独立计数", async t => {
  const { put, install } = await packages(t);
  await install();
  const counter = store + "/counter";
  await put(counter + "/package.json", { name: "counter" });
  await put(counter + "/jr.yaml", "exports: {actions: {count: ./counter.mjs}}");
  await put(counter + "/counter.mjs", "let n = 0; export const key = x => x; export default () => ++n;");
  const provider = await put(pkg + "/jr.yaml", `defaultAction: route
plugins: {private: {package: counter}}
exports: {actions: {route: ./route.yaml}}
`);
  await put(pkg + "/route.yaml", "run: {$private.count: same}");
  const suite = await put("suite/jr.yaml", {
    defaultAction: "route", plugins,
    exports: { actions: { route: "./default.yaml", named: "./named.yaml" } },
  });
  await put("suite/default.yaml", "run: {$lib: {}}");
  await put("suite/named.yaml", "run: {$lib.route: {}}");
  const local = (await loadActions(suite)).registry;
  assert(local.has("lib") && local.has("lib.route"));
  assert(!local.has("lib.private.count"));
  const app = await put("app/jr.yaml", "plugins: {left: ../suite/jr.yaml, right: ../suite/jr.yaml}");
  const { registry } = await loadActions(app);
  assert(!registry.has("left.lib") && !registry.has("left.lib.route") && !registry.has("left.lib.private.count"));
  assert(!(await loadActions(provider)).registry.has("private"), "没有 defaultAction 时不能自动选择唯一动作");
  const tasks = ["left", "left.route", "left.named", "right"].map(id => ({ id, run: { ["$" + id]: {} } }));
  const [a, b, c, d] = await createRuntime(registry).run(expand({ tasks }, registry), "alias");
  assert.equal(a.result, b.result);
  assert.equal(a.result, c.result);
  assert.deepEqual(new Set([a.result, d.result]), new Set([1, 2]));
});
