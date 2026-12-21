// node workflows/command-tree.ts；直接验证源码与独立构建共用的命令边界。
import assert from "node:assert/strict";
import { projectCommands } from "../plugins/cli/mounts.ts";
import { commandTargets, runCommand } from "../plugins/cli/tree.ts";
import { helpExamples } from "./support/help.ts";

const spec = {
  description: "查看模型或运行文件",
  help: "第一个段落。\n\n第二个段落。",
  examples: ["{cli} models list", "{cli} demo.ts --run"],
  options: {
    "api-url": { type: "string", description: "服务地址" },
    verbose: { type: "boolean", default: false },
    quiet: { type: "boolean" },
  },
  exclusive: ["verbose", "quiet"],
  commands: {
    "<file> [--run]": { call: "$run", description: "加载文件", examples: ["{cli} a.ts"] },
    "models list": "./file.ts#fn",
    models: {
      description: "模型管理",
      alias: "m",
      options: { limit: { type: "integer", field: "count", default: 2, description: "最大数量" } },
      commands: {
        "info <model> [--save-as <path>]": {
          call: "$md.info", aliases: ["show"], description: "查看详情",
          help: "模型名区分大小写。用 {cli} 查询，根名为 {name}。",
          examples: ["models info A", "{cli} B", { model: "Quick start", count: 3, saveAs: "--help" }],
        },
        "remove <model...>": { call: "$md.remove", output: "terminal" },
      },
    },
    "inspect <model>": "$md.info",
  },
};
const name = "tools.md";
assert.deepEqual(commandTargets(spec), ["$run", "./file.ts#fn", "$md.info", "$md.remove"]);

const echo = async (target: string, input: unknown) => ({ target, input });
async function check(declaration: unknown, args: string[], target: string, input: unknown) {
  const result = await runCommand(name, declaration, args, echo);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { target, input });
}

// 声明在前的文件入口不能吞掉字面命令，也不能把自己的选项传给兄弟节点。
await check(spec, ["models", "list"], "./file.ts#fn", { verbose: false, count: 2 });
await check(spec, ["--", "models"], "$run", { file: "models", verbose: false });
await check(spec, ["a b.ts", "--run"], "$run", { file: "a b.ts", run: true, verbose: false });
await check(spec, ["-"], "$run", { file: "-", verbose: false });
await check(spec, ["--api-url", "models", "m", "--limit=3", "show", "A", "--quiet", "--save-as", "a b"],
  "$md.info", { model: "A", count: 3, apiUrl: "models", quiet: true, verbose: false, saveAs: "a b" });

const direct = { "copy <src-file> [dest] [tags...]": "./copy.ts#copy" };
await check(direct, ["copy", "a"], "./copy.ts#copy", { srcFile: "a", tags: [] });
await check(direct, ["copy", "a", "b", "tag", "--", "--help"], "./copy.ts#copy",
  { srcFile: "a", dest: "b", tags: ["tag", "--help"] });

async function noCall(args: string[], code: number, declaration: unknown = spec) {
  let called = false;
  const result = await runCommand(name, declaration, args, async () => { called = true; }, "jr tools.md");
  assert.equal(called, false, args.join(" "));
  assert.equal(result.exitCode, code, result.stderr);
  assert.equal(code === 0 ? result.stderr : result.stdout, "");
  return code === 0 ? result.stdout : result.stderr;
}
// 同一选项名在子命令上改绑后，不能把在父级输入的值交给另一个字段。
const rebound = {
  options: { dir: "string" },
  commands: { save: { call: "$save", options: { dir: { type: "string", field: "destination" } } } },
};
assert.match(await noCall(["--dir", "here", "save"], 2, rebound), /--dir.*save/);
await check(rebound, ["save", "--dir", "here"], "$save", { destination: "here" });

// 叶子只新增位置参数或互斥组时，也要对照继承的选项校验。
const { options, exclusive } = spec;
assert.throws(() => commandTargets({ options, commands: { "get <api-url>": "$get" } }), /get.*字段重复/);
assert.throws(() => commandTargets({ "get <item-id> <itemId>": "$get" }), /get.*字段重复/);
assert.throws(() => commandTargets({ options, commands: { get: { call: "$get", exclusive: ["quiet", "missing"] } } }),
  /get.*exclusive/);
assert.throws(() => commandTargets({ options, exclusive, commands: { get: { call: "$get", options: { quiet: null } } } }),
  /get.*exclusive/);

// 没有默认值的开关在省略时缺少字段，不能表示显式 false。
const switches = { call: "$run", options: spec.options };
assert.throws(() => commandTargets({ ...switches, example: { quiet: false } }), /quiet.*false/);
const silent = { ...switches, example: { verbose: false } };
assert.deepEqual(helpExamples(await noCall(["--help=cli"], 0, silent)), ["jr tools.md"]);
await check(silent, [], "$run", { verbose: false });

const root = await noCall([], 0);
assert.match(root, /查看模型或运行文件.*第一个段落。\n\n第二个段落。/s);
assert.match(root, /models.*模型管理/);
assert.match(root, /jr tools\.md models list.*jr tools\.md demo\.ts --run/s);
assert.match(root, /加载文件.*jr tools\.md a\.ts/s);
assert.doesNotMatch(root, /模型名区分大小写/);
const group = await noCall(["models"], 0);
assert.match(group, /info.*show.*查看详情/);
assert.match(group, /tools\.md models .*--help/);
for (const args of [["models", "info", "--help"], ["-h", "models", "info"]]) {
  const leaf = await noCall(args, 0);
  assert.match(leaf, /tools\.md models info <model>/);
  assert.match(leaf, /模型名区分大小写。.*--api-url.*服务地址.*--limit.*最大数量.*jr tools\.md models info A/s);
}
const aliasHelp = await noCall(["m", "show", "--help"], 0);
assert.match(aliasHelp, /用 jr tools\.md m show 查询，根名为 tools\.md/);
assert.match(aliasHelp, /--help=cli/);
const textExamples = ["jr tools.md models info A", "jr tools.md m show B"];
const modelInput = { model: "Quick start", count: 3, saveAs: "--help" };
assert.deepEqual(helpExamples(aliasHelp), [...textExamples, modelInput]);
const aliasCli = await noCall(["--help=cli", "m", "show"], 0);
assert.deepEqual(helpExamples(aliasCli), [...textExamples, 'jr tools.md m show "Quick start" --limit 3 --save-as=--help']);
await check(spec, ["m", "show", "Quick start", "--limit", "3", "--save-as=--help"], "$md.info",
  { ...modelInput, verbose: false });

// 只消费命中的命令词。回退和叶子都不能截走下游的选项、帮助或分隔符。
const forward = {
  call: "$fallback", argv: true, example: { args: ["info", "A", "--help"] },
  commands: {
    run: { call: "$run", argv: true, alias: "r", description: "执行请求" },
    "info <id> [--all]": "$info",
  },
};
assert.deepEqual(commandTargets(forward), ["$fallback", "$run", "$info"]);
for (const args of [["--version"], ["tool", "--help"], ["-h", "run"], ["--", "run", "-h"]]) {
  await check(forward, args, "$fallback", { args: [...args] });
}
await check(forward, ["run"], "$run", { args: [] });
await check(forward, ["run", "--", "--help=cli"], "$run", { args: ["--", "--help=cli"] });
assert.deepEqual(helpExamples(await noCall(["--help=cli"], 0, forward)), ["jr tools.md info A --help"]);
await check(forward, ["r", "a b", "", "--help", "--", "-h", "--version"], "$run",
  { args: ["a b", "", "--help", "--", "-h", "--version"] });
await check(forward, ["info", "A", "--all"], "$info", { id: "A", all: true });
for (const args of [[], ["-h"], ["--help"]]) {
  assert.match(await noCall(args, 0, forward), /子命令：.*执行请求/s);
}
for (const flag of ["-h", "--help", "--help=cli"]) {
  assert.match(await noCall(["run", flag], 0, forward), /^用法：jr tools\.md run /);
}
assert.match(await noCall(["info", "A", "--help"], 0, forward), /info <id>/);
assert.throws(() => commandTargets({ "run <file>": { call: "$run", argv: true } }), /run.*argv/);
assert.throws(() => commandTargets({ options: { verbose: "boolean" }, commands: forward.commands }), /run.*argv/);
assert.throws(() => commandTargets({ ...forward, options: { verbose: "boolean" } }), /argv/);
assert.throws(() => commandTargets({ argv: true, commands: forward.commands }), /argv.*call/);
assert.throws(() => commandTargets({ call: "$run", argv: "true" }), /argv/);

// 根回退只消费命令词；分组选项的值即使与命令同名，也不能改变分派。
const tools = {
  call: "$fallback", argv: true,
  commands: {
    catalog: {
      options: { source: "string", version: "string" },
      exclusive: ["source", "version"],
      commands: { "info <name>": "$info", list: "$list" },
    },
    "exec <target> [input...]": {
      call: "$exec", stopAtPositional: true, options: { "config-file": "string" },
      example: { target: "echo", input: ["--help=cli", "$HOME", ""], configFile: "a b" },
    },
  },
};
await check(tools, ["catalog", "--source", "list", "info", "x"], "$info", { source: "list", name: "x" });
await check(tools, ["catalog", "--source=local", "list"], "$list", { source: "local" });
assert.match(await noCall(["catalog", "--source", "local", "list", "--version=v"], 2, tools), /互斥/);
assert.match(await noCall(["catalog", "list", "extra"], 2, tools), /用法/);

// 子命令不能把命令词前的未知选项收为自己的选项或原始参数。
assert.match(await noCall(["--save-as=x", "models", "info", "A"], 2), /--save-as/);
assert.match(await noCall(["--unknown", "run", "x"], 2, { commands: forward.commands }), /--unknown/);
const changed = { options: { mode: "boolean" }, commands: { get: { call: "$get", options: { mode: "string" } } } };
assert.match(await noCall(["--mode", "get", "file"], 2, changed), /--mode/);
await check(changed, ["get", "--mode", "file"], "$get", { mode: "file" });
const relay = {
  options: { source: "string" },
  commands: { raw: { call: "$raw", argv: true, options: { source: null } } },
};
assert.match(await noCall(["--source", "local", "raw"], 2, relay), /--source/);
await check(relay, ["raw", "--source", "local"], "$raw", { args: ["--source", "local"] });
assert.match(await noCall(["-h", "raw", "x"], 0, relay), /用法：jr tools\.md raw /);

// 同名选项不能让默认签名的私有参数、已移除或已改型的参数越过分组边界。
const scoped = {
  options: { limit: "string" },
  commands: {
    "[--force]": "$default",
    "erase [--force]": "$erase",
    local: { options: { limit: null }, commands: { "get [--limit <n>]": "$get" } },
    count: { options: { limit: "integer" }, call: "$count" },
  },
};
assert.match(await noCall(["--force", "erase"], 2, scoped), /--force/);
assert.match(await noCall(["--limit=2", "local", "get"], 2, scoped), /--limit/);
assert.match(await noCall(["--limit=02", "count"], 2, scoped), /--limit/);
await check(scoped, ["count", "--limit=02"], "$count", { limit: 2 });
await check(scoped, ["--limit=02", "erase", "--force"], "$erase", { limit: "02", force: true });

// 只解析位置参数之前的选项。分隔符在首项前被消费，在首项后是输入的一部分。
await check(tools, ["exec", "--config-file", "a b", "echo", "--help", "-1", "--", "--config-file", ""],
  "$exec", { configFile: "a b", target: "echo", input: ["--help", "-1", "--", "--config-file", ""] });
await check(tools, ["exec", "--config-file=--help", "echo", "-h"],
  "$exec", { configFile: "--help", target: "echo", input: ["-h"] });
await check(tools, ["exec", "--", "--help", "-1"], "$exec", { target: "--help", input: ["-1"] });
assert.deepEqual(helpExamples(await noCall(["exec", "--help=cli"], 0, tools)),
  ['jr tools.md exec --config-file "a b" echo --help=cli \'$HOME\' ""']);
await check(tools, ["exec", "--config-file", "a b", "echo", "--help=cli", "$HOME", ""], "$exec",
  { configFile: "a b", target: "echo", input: ["--help=cli", "$HOME", ""] });
assert.match(await noCall(["exec", "--config-file=x", "-h", "echo"], 0, tools), /exec .*<target>/);
assert.match(await noCall(["exec", "--unknown", "echo", "--help"], 2, tools), /--unknown/);
assert.match(await noCall(["exec", "--config-file"], 2, tools), /--config-file/);
assert.throws(() => commandTargets({ call: "$exec", stopAtPositional: "true" }), /stopAtPositional/);
assert.throws(() => commandTargets({ ...forward, stopAtPositional: true }), /stopAtPositional/);

// 旧声明不能悄悄改传原路径；显式命令表里的同名命令仍可用。
const inputGroup = { commands: { input: "$show", inputFields: "$show" } };
await check(inputGroup, ["input"], "$show", {});
await check(inputGroup, ["inputFields"], "$show", {});
for (const [field, value] of Object.entries({ input: "file", inputFields: { path: "file" } })) {
  const declaration = { call: "$read", [field]: value };
  const error = new RegExp("read.*" + field + "\\b.*已移除");
  assert.throws(() => commandTargets({ "read <path>": declaration }), error);
  // 顶层签名会拆成分组和默认调用，不能在拆分时丢掉非法字段。
  const project = projectCommands({
    file: "jr.yaml", name: "demo", version: "1", doc: {}, cli: { "read <path>": declaration },
  }, new Map());
  assert.throws(() => project.declarations().next(), error);
}

// 发现时按所在节点的真实签名校验，不能等到查看帮助或运行时才报错。
assert.throws(() => commandTargets({ ...forward, example: { args: [1] } }), /example.*args/);
assert.throws(() => commandTargets({ commands: direct, example: {} }), /example.*分组/);
let legacyCalls = 0;
const legacy = await runCommand("notes", { commands: {
  "show <id>": { call: "$show", example: ["show A", "show B"] },
} }, ["show", "--help"], async () => { legacyCalls++; });
assert.equal(legacyCalls, 0, "帮助不执行命令");
assert.equal(legacy.exitCode, 0, legacy.stderr);
assert.deepEqual(helpExamples(legacy.stdout), ["notes show A", "notes show B"]);
assert.throws(() => commandTargets({ ...spec, examples: [{ file: "a", verbose: true, quiet: true }] }), /examples.*互斥/);
assert.throws(() => commandTargets({ "get <id>": { call: "$get", example: {} } }), /get.*example.*<id>/);
assert.throws(() => commandTargets({ ...spec, example: { file: "a", typo: true } }), /example.*typo/);
assert.throws(() => commandTargets({ ...spec, examples: ["demo", { file: "a", run: "true" }] }),
  /examples\[1\].*run.*boolean/);
assert.throws(() => commandTargets({ "copy <src-file> [dest] [tags...]": {
  call: "$copy", example: { srcFile: "a", tags: ["tag"] },
} }), /example.*dest/);
const collision = {
  commands: { "<file> [--run]": "$run", models: "$list" },
  examples: [{ file: "models", run: true }],
};
assert.deepEqual(helpExamples(await noCall(["--help=cli"], 0, collision)), ["jr tools.md --run -- models"]);
await check(collision, ["models"], "$list", {});
await check(collision, ["--run", "--", "models"], "$run", { file: "models", run: true });

// 示例相对于调用方的根名称；YAML 块标量的结尾换行不应多占一行。
const title = await runCommand(name, {
  "title format <text>": {
    call: "$format", help: "保留第一段。\n\n保留第二段。\n",
    examples: ["title format X", "{cli} Y"],
  },
}, ["title", "format", "--help"], echo);
assert.equal(title.exitCode, 0, title.stderr);
assert.deepEqual(helpExamples(title.stdout), ["tools.md title format X", "tools.md title format Y"]);
assert.match(title.stdout, /保留第一段。\n\n保留第二段。\n\n选项：/);

const invalid: [string[], RegExp][] = [
  [["models", "missing"], /missing/],
  [["models", "list", "--run"], /--run/],
  [["models", "list", "--limit", "2.5"], /--limit/],
  [["models", "list", "--limit"], /--limit/],
  [["models", "list", "--limit=1", "--limit=2"], /--limit.*重复/],
  [["--quiet", "models", "list", "--verbose"], /--verbose.*--quiet/],
  [["models", "remove"], /<model\.\.\.>/],
  [["models", "info", "a", "b"], /<model>/],
];
for (const [args, pattern] of invalid) assert.match(await noCall(args, 2), pattern);
assert.throws(() => commandTargets({ "copy <src...> [dest]": "$copy" }), /多值/);
assert.throws(() => commandTargets({ "go <out-dir> [--out-dir <path>]": "$go" }), /字段重复/);
assert.throws(() => commandTargets({ "go <id>": "$a", "go [file]": "$b" }), /路径重复/);
assert.throws(() => commandTargets({ ...spec, alias: "t" }), /根命令.*alias/);
const invalidRoot = await runCommand(name, { ...spec, aliases: ["t"] }, ["--help"], echo);
assert.equal(invalidRoot.exitCode, 2);
assert.equal(invalidRoot.stdout, "");
assert.match(invalidRoot.stderr, /根命令.*aliases/);

const upload = { "add <file> --out-dir <path> [--dry-run]": "$add" };
await check(upload, ["add", "a", "--out-dir=a b", "--dry-run"], "$add", { file: "a", outDir: "a b", dryRun: true });
const missing = await runCommand(name, upload, ["add", "a"], echo);
assert.equal(missing.exitCode, 2);
assert.match(missing.stderr, /--out-dir/);

const terminal = { stdout: "已删除", stderr: "警告\n", exitCode: 3 };
assert.deepEqual(await runCommand(name, { ...forward, output: "terminal" }, ["run", "x", "-h"], async () => terminal), terminal);
let removed: unknown;
assert.deepEqual(await runCommand(name, spec, ["models", "remove", "A", "B"], async (_, input) => {
  removed = input;
  return terminal;
}), terminal);
assert.deepEqual(removed, { model: ["A", "B"], count: 2, verbose: false });
const text = async () => "A\n";
assert.deepEqual(await runCommand(name, spec, ["models", "list"], text), { stdout: "A\n", stderr: "", exitCode: 0 });
assert.deepEqual(await runCommand(name, { list: { call: "$list", output: "json" } }, ["list"], text),
  { stdout: '"A\\n"\n', stderr: "", exitCode: 0 });
assert.deepEqual(await runCommand(name, spec, ["models", "list"], async () => { throw new Error("读取失败"); }),
  { stdout: "", stderr: "读取失败\n", exitCode: 1 });
console.log("CLI 命令树：目标发现、分派、参数、argv 转发与回退、逐级帮助、终端结果与错误边界通过");
