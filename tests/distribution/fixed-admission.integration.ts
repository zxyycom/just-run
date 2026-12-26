// node tests/distribution/fixed-admission.integration.ts [just-run.min.mjs]，只在临时项目构建并运行移出的单文件。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "../../plugins/build/index.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr fixed-"));
const root = lab.path;
const home = process.env.JR_HOME = join(root, "home");
const cli = process.argv[2] ? resolve(process.argv[2]) : sourceLauncher;
const alone = join(root, "alone");
await mkdir(alone);
const put = (file: string, body: string) => writeFile(join(root, file), body);
function run(cwd: string, as: string, ...args: string[]) {
  return execFileSync(process.execPath, args, {
    cwd, encoding: "utf8", windowsHide: true, timeout: 30_000, stdio: "pipe",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: as, JR_HOME: home,
      HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, NODE_OPTIONS: "--no-global-search-paths",
    },
  }).trim();
}
await put("copy.mjs", `import { appendFileSync } from "node:fs";
export default () => { appendFileSync("calls", "x"); return "ok"; };`);
await put("child.yaml", "run: {$copy: {}}");
await put("outer.yaml", "run: {$inner: {}}");
await put("lib.yaml", "exports: {actions: {copy: ./copy.mjs}}");
// 构建规则矩阵走插件入口，涉及源码与制品一致性时再过 CLI。
for (const [manifest, reason] of [
  ["plugins: {copy: {module: ./copy.mjs, hosted: true}}\nexports: {cli: {sample: {call: $copy}}}", /hosted.*openProject/],
  ["plugins: {lib: ./lib.yaml}\ndeployment: {lib.copy: {action: remote}}\nexports: {cli: {sample: {call: $lib.copy}}}", /deployment\.lib\.copy.*openProject/],
  ["plugins: {copy: ./copy.mjs}\nexports: {actions: {inner: {module: ./child.yaml, hosted: true}}}", /hosted.*openProject/],
] as const) {
  await put("jr.yaml", manifest);
  await assert.rejects(build({ file: join(root, "jr.yaml"), args: [] }), reason);
}
// 只构建 outer，沿依赖的默认动作进入子组合，不能靠另行构建 inner 触发拒绝。
await put("provider.yaml", `defaultAction: inner
plugins: {copy: ./copy.mjs}
deployment: {copy: {action: remote}}
exports: {actions: {inner: ./child.yaml}}`);
await put("jr.yaml", `plugins: {inner: ./provider.yaml}
exports: {cli: {sample: ./outer.yaml}}`);
const buildCli = () => run(root, "global-jr", cli, "build");
assert.throws(buildCli, { status: 1, stderr: /deployment\.copy.*openProject/ });
console.log("直绑强制托管、依赖别名和嵌套部署均在构建时拒绝");

// 同一调用在源码与制品中都不能绕过提供方的重名；未点名的动作不应读取其 Schema。
const book = (conflict: boolean) => put("book.yaml", `plugins: ${conflict ? "{count: ./private.mjs}" : "{}"}
exports:
  actions:
    count: ./count.mjs
    other: {module: ./missing.mjs, schema: ./missing.json}
`);
await put("jr.yaml", "plugins: {book: ./book.yaml}\nexports: {cli: {size: {call: $book.count}}}");
await put("count.mjs", "export default () => 5;");
await put("private.mjs", "export default () => 42;");
await book(true);
const size = () => run(root, "jr", cli, "size");
for (const attempt of [size, buildCli]) {
  assert.throws(attempt, { status: 1, stderr: /book\.yaml.*最终名称冲突 count/ });
}
const buildCount = () => build({ file: join(root, "book.yaml"), args: [join(root, "count-out")] }, { entries: { actions: ["count"] } });
await assert.rejects(buildCount(), /book\.yaml.*最终名称冲突.*count/);
await book(false);
assert.deepEqual((await buildCount()).entries, { actions: ["count"] });
assert.equal(size(), "5");
buildCli();
assert.equal(run(alone, "", join(root, "dist/size.mjs")), "5");

await put("jr.yaml", `limits: {cpu: 1}
deployment: {unused: {action: remote}}
plugins:
  unused: {module: ./unused.mjs, hosted: true}
  copy: {module: ./copy.mjs, hosted: false, uses: {cpu: 1}}
  over: {module: ./copy.mjs, uses: {cpu: 2}}
exports:
  actions:
    inner: ./child.yaml
    holding: {module: ./child.yaml, uses: {cpu: 1}}
  cli:
    sample:
      commands: {direct: $copy, nested: $inner, over: $over, holding: $holding}
    fixed: ./outer.yaml
`);
buildCli();
for (const name of ["sample.mjs", "fixed.mjs"]) await copyFile(join(root, "dist", name), join(alone, name));
const sample = (name: string) => run(alone, "", "sample.mjs", name);
assert.equal(sample("direct"), "ok");
assert.equal(sample("nested"), "ok");
assert.equal(JSON.parse(run(alone, "", "fixed.mjs")), "ok");
assert.throws(() => sample("over"), { status: 1, stderr: /cpu.*需要 2.*上限 1/ });
// 父动作占满唯一额度，子组合若另开池就会再次执行 copy。
assert.throws(() => sample("holding"), { status: 1, stderr: /cpu.*已用 1.*上限 1/ });
assert.equal(await readFile(join(alone, "calls"), "utf8"), "xxx");
console.log("独立命令与 YAML 组合按项目额度准入，超限及父项占满时未执行业务");
