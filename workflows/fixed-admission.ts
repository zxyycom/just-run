// node workflows/fixed-admission.ts [just-run.min.mjs]，只在临时项目构建并运行移出的单文件。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr fixed-"));
const root = lab.path;
const cli = process.argv[2] ? resolve(process.argv[2]) : resolve(import.meta.dirname, "../src/cli.ts");
const alone = join(root, "alone");
await mkdir(alone);
const put = (file: string, body: string) => writeFile(join(root, file), body);
function run(cwd: string, as: string, ...args: string[]) {
  return execFileSync(process.execPath, args, {
    cwd, encoding: "utf8", windowsHide: true, timeout: 30_000, stdio: "pipe",
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: as, JR_HOME: join(root, "home"),
      HOME: root, USERPROFILE: root, TEMP: root, TMP: root, TMPDIR: root, NODE_OPTIONS: "--no-global-search-paths",
    },
  }).trim();
}
const build = () => run(root, "global-jr", cli, "build");
await put("copy.mjs", `import { appendFileSync } from "node:fs";
export default () => { appendFileSync("calls", "x"); return "ok"; };`);
await put("child.yaml", "run: {$copy: {}}");
await put("outer.yaml", "run: {$inner: {}}");
await put("lib.yaml", "exports: {actions: {copy: ./copy.mjs}}");
for (const [manifest, stderr] of [
  ["plugins: {copy: {module: ./copy.mjs, hosted: true}}\nexports: {cli: {sample: {call: $copy}}}", /hosted.*openProject/],
  ["plugins: {lib: ./lib.yaml}\ndeployment: {lib.copy: {action: remote}}\nexports: {cli: {sample: {call: $lib.copy}}}", /deployment\.lib\.copy.*openProject/],
  ["plugins: {copy: ./copy.mjs}\ndeployment: {copy: {action: remote}}\nexports: {cli: {sample: ./outer.yaml}, actions: {inner: ./child.yaml}}", /deployment\.copy.*openProject/],
  ["plugins: {copy: ./copy.mjs}\nexports: {actions: {inner: {module: ./child.yaml, hosted: true}}}", /hosted.*openProject/],
] as const) {
  await put("jr.yaml", manifest);
  assert.throws(build, { status: 1, stderr });
}
console.log("直绑强制托管、依赖别名和嵌套部署均在构建时拒绝");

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
build();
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
