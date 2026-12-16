// node workflows/build-composition.ts；仅用临时项目和 PATH 中的 Bun。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readDocument } from "../src/config.ts";
import { object } from "../src/model.ts";

await using temp = await mkdtempDisposable(join(tmpdir(), "jr composition-"));
const cli = join(import.meta.dirname, "../src/cli.ts");
const env = { ...process.env, JR_HOME: join(temp.path, "home") };
function run(cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, args, { cwd, env, encoding: "utf8", windowsHide: true }).trim();
}

const command = join(temp.path, "command");
const action = join(temp.path, "action");
await mkdir(command);
await mkdir(action);
{
  await using project = await mkdtempDisposable(join(temp.path, "math-"));
  const put = (name: string, text: string) => writeFile(join(project.path, name), text);
  await put("jr.yaml", `plugins:
  compute: {module: ./compute.mjs, slots: [/args, /op, /unused]}
  add: ./math.mjs#add
  fail: ./math.mjs#fail
  unrelated: ./other.mjs
exports:
  cli: {sum: ./sum.yaml}
  actions: {total: ./total.yaml}
`);
  await put("math.mjs", `export const add = ({a, b}) => a + b;
export function fail() { throw new Error("未访问的槽位不应执行"); }`);
  await put("other.mjs", "export default x => x;");
  await put("compute.mjs", `export default async ({args, op, label}, ctx) => {
  const input = await ctx.get(args);
  if (Array.isArray(input) && input.some(arg => typeof arg !== "string")) throw new Error("需要原始字符串参数");
  const [a, b] = Array.isArray(input) ? input.map(Number) : [input.a, input.b];
  const sum = await ctx.call(op, {a, b});
  if (!label) return sum;
  input.a = 42;
  return {sum, label, original: await ctx.get(args)};
}`);
  const slots = "args: {$input: {}}, op: {$add: {}}, unused: {$fail: {}}";
  await put("sum.yaml", "run: {$compute: {" + slots + "}}");
  await put("total.yaml", "run: {$compute: {" + slots + ", label: {$input: literal}}}");
  assert.equal(run(project.path, cli, "sum", "7", "2"), "9");
  run(project.path, cli, "build");
  const dist = join(project.path, "dist");
  const report = await readDocument(join(dist, "build.json"));
  assert(object(report) && object(report.files));
  for (const [name, dir] of [["sum", command], ["total", action]]) {
    const file = name + ".mjs";
    const info: unknown = report.files[file];
    assert(object(info) && Array.isArray(info.inputs));
    assert.deepEqual(info.inputs.sort(), ["compute.mjs", "math.mjs", name + ".yaml"].sort());
    await copyFile(join(dist, file), join(dir, file));
  }
}

// 作者目录已释放，每个目录只有一件独立制品。
assert.equal(run(command, "sum.mjs", "7", "2"), "9");
const cwd = process.cwd();
try {
  process.chdir(action);
  const { default: total } = await import(pathToFileURL(join(action, "total.mjs")).href);
  const left = { a: 7, b: 2 };
  const right = { a: 1, b: 3 };
  const pending = Promise.all([total(left), total(right)]);
  left.a = 0;
  assert.deepEqual(await pending, [
    { sum: 9, label: { $input: "literal" }, original: { a: 7, b: 2 } },
    { sum: 4, label: { $input: "literal" }, original: { a: 1, b: 3 } },
  ]);
} finally {
  process.chdir(cwd);
}
console.log("固定组合 CLI 与动作独立交付、按需取值、并发输入隔离和依赖裁剪通过");
