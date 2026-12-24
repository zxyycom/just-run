import assert from "node:assert/strict";
import { test } from "node:test";
import { projectCommands } from "../../plugins/cli/mounts.ts";
import { commandTargets, runCommand } from "../../plugins/cli/tree.ts";
import { helpExamples } from "../support/help.ts";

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

const echo = async (target: string, input: unknown) => ({ target, input });
async function check(declaration: unknown, args: string[], target: string, input: unknown) {
  const result = await runCommand(name, declaration, args, echo);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { target, input });
}

async function noCall(args: string[], code: number, declaration: unknown = spec) {
  let called = false;
  const result = await runCommand(name, declaration, args, async () => { called = true; }, "jr tools.md");
  assert.equal(called, false, args.join(" "));
  assert.equal(result.exitCode, code, result.stderr);
  assert.equal(code === 0 ? result.stderr : result.stdout, "");
  return code === 0 ? result.stdout : result.stderr;
}

const direct = { "copy <src-file> [dest] [tags...]": "./copy.ts#copy" };

const forward = {
  call: "$fallback", argv: true, example: { args: ["info", "A", "--help"] },
  commands: {
    run: { call: "$run", argv: true, alias: "r", description: "执行请求" },
    "info <id> [--all]": "$info",
  },
};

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

test("字面命令优先于默认文件签名，别名与可变参数按所选签名传值", async () => {
  assert.deepEqual(new Set(commandTargets(spec)), new Set(["$run", "./file.ts#fn", "$md.info", "$md.remove"]));
  await check(spec, ["models", "list"], "./file.ts#fn", { verbose: false, count: 2 });
  await check(spec, ["--", "models"], "$run", { file: "models", verbose: false });
  await check(spec, ["a b.ts", "--run"], "$run", { file: "a b.ts", run: true, verbose: false });
  await check(spec, ["-"], "$run", { file: "-", verbose: false });
  await check(spec, ["--api-url", "models", "m", "--limit=3", "show", "A", "--quiet", "--save-as", "a b"],
    "$md.info", { model: "A", count: 3, apiUrl: "models", quiet: true, verbose: false, saveAs: "a b" });
  await check(direct, ["copy", "a"], "./copy.ts#copy", { srcFile: "a", tags: [] });
  await check(direct, ["copy", "a", "b", "tag", "--", "--help"], "./copy.ts#copy",
    { srcFile: "a", dest: "b", tags: ["tag", "--help"] });
});

test("首个位置参数之后的未知选项不回显疑似值，并按签名提示", async () => {
  const settings = { "set <name> <field> <value>": "$set" };
  assert.match(await noCall(["set", "--unknown", "image"], 2, settings), /未知选项 --unknown/);
  for (const args of [["set", "image"], ["set", "image", "credentials"]]) {
    const error = await noCall([...args, "-PRIVATE_MARKER"], 2, settings);
    assert.match(error, /未知选项.*--/);
    assert.doesNotMatch(error, /PRIVATE_MARKER/);
  }
  const complete = ["set", "image", "amount", "1"];
  for (const args of [complete, [...complete, "extra"]]) {
    const error = await noCall([...args, "--PRIVATE_MARKER"], 2, settings);
    assert.doesNotMatch(error, /PRIVATE_MARKER/);
    assert.match(error, /用法：jr tools\.md set <name> <field> <value>/);
  }
  const variadic = await noCall(["copy", "a", "b", "tag", "--PRIVATE_MARKER"], 2, direct);
  assert.doesNotMatch(variadic, /PRIVATE_MARKER/);
  assert.match(variadic, /未知选项；tags .*--/);
  await check(settings, ["set", "image", "amount", "--", "-1"], "$set",
    { name: "image", field: "amount", value: "-1" });
});

test("子级改绑选项、移除选项或修改类型后，前置值不能跨过命令词", async () => {
  const rebound = {
    options: { dir: "string" },
    commands: { save: { call: "$save", options: { dir: { type: "string", field: "destination" } } } },
  };
  assert.match(await noCall(["--dir", "here", "save"], 2, rebound), /--dir.*save/);
  await check(rebound, ["save", "--dir", "here"], "$save", { destination: "here" });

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
});

test("声明时校验继承选项、字段冲突和互斥组", () => {
  const { options, exclusive } = spec;
  assert.throws(() => commandTargets({ options, commands: { "get <api-url>": "$get" } }), /get.*字段重复/);
  assert.throws(() => commandTargets({ "get <item-id> <itemId>": "$get" }), /get.*字段重复/);
  assert.throws(() => commandTargets({ options, commands: { get: { call: "$get", exclusive: ["quiet", "missing"] } } }),
    /get.*exclusive/);
  assert.throws(() => commandTargets({ options, exclusive, commands: { get: { call: "$get", options: { quiet: null } } } }),
    /get.*exclusive/);
  assert.throws(() => commandTargets({ "copy <src...> [dest]": "$copy" }), /多值/);
  assert.throws(() => commandTargets({ "go <out-dir> [--out-dir <path>]": "$go" }), /字段重复/);
  assert.throws(() => commandTargets({ "go <id>": "$a", "go [file]": "$b" }), /路径重复/);
  assert.throws(() => commandTargets({ ...spec, alias: "t" }), /根命令.*alias/);
});

test("示例中的 false 只能由显式布尔默认值表达", async () => {
  const switches = { call: "$run", options: spec.options };
  assert.throws(() => commandTargets({ ...switches, example: { quiet: false } }), /quiet.*false/);
  const silent = { ...switches, example: { verbose: false } };
  assert.deepEqual(helpExamples(await noCall(["--help=cli"], 0, silent)), ["jr tools.md"]);
  await check(silent, [], "$run", { verbose: false });
});

test("帮助只展示所选层级，别名示例按实际调用路径渲染且不执行业务", async () => {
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
    assert.match(leaf, /模型名区分大小写/);
    assert.match(leaf, /--api-url.*服务地址/);
    assert.match(leaf, /--limit.*最大数量/);
    assert.match(leaf, /jr tools\.md models info A/);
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
});

test("argv 回退只消费命中的命令词，保留下游选项、帮助和分隔符", async () => {
  assert.deepEqual(new Set(commandTargets(forward)), new Set(["$fallback", "$run", "$info"]));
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
});

test("原始转发不能与继承选项、位置签名或 stopAtPositional 并用", () => {
  assert.throws(() => commandTargets({ "run <file>": { call: "$run", argv: true } }), /run.*argv/);
  assert.throws(() => commandTargets({ options: { verbose: "boolean" }, commands: forward.commands }), /run.*argv/);
  assert.throws(() => commandTargets({ ...forward, options: { verbose: "boolean" } }), /argv/);
  assert.throws(() => commandTargets({ argv: true, commands: forward.commands }), /argv.*call/);
  assert.throws(() => commandTargets({ call: "$run", argv: "true" }), /argv/);
  assert.throws(() => commandTargets({ call: "$exec", stopAtPositional: "true" }), /stopAtPositional/);
  assert.throws(() => commandTargets({ ...forward, stopAtPositional: true }), /stopAtPositional/);
});

test("分组选项值即使命中命令词也不改变分派，互斥跨越命令词生效", async () => {
  await check(tools, ["catalog", "--source", "list", "info", "x"], "$info", { source: "list", name: "x" });
  await check(tools, ["catalog", "--source=local", "list"], "$list", { source: "local" });
  assert.match(await noCall(["catalog", "--source", "local", "list", "--version=v"], 2, tools), /互斥/);
  assert.match(await noCall(["catalog", "list", "extra"], 2, tools), /用法/);
});

test("stopAtPositional 仅在首项之前消费选项、帮助或分隔符", async () => {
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
});

test("拒绝已移除的输入声明，但 input 和 inputFields 仍可用作命令名", async () => {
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
});

test("发现时拒绝无法按签名表达的示例，旧式文本示例仍按本级渲染", async () => {
  assert.throws(() => commandTargets({ ...forward, example: { args: [1] } }), /example.*args/);
  assert.throws(() => commandTargets({ commands: direct, example: {} }), /example.*分组/);
  const legacy = await noCall(["show", "--help"], 0, { commands: {
    "show <id>": { call: "$show", example: ["show A", "show B"] },
  } });
  assert.deepEqual(helpExamples(legacy), ["jr tools.md show A", "jr tools.md show B"]);
  assert.throws(() => commandTargets({ ...spec, examples: [{ file: "a", verbose: true, quiet: true }] }), /examples.*互斥/);
  assert.throws(() => commandTargets({ "get <id>": { call: "$get", example: {} } }), /get.*example.*<id>/);
  assert.throws(() => commandTargets({ ...spec, example: { file: "a", typo: true } }), /example.*typo/);
  assert.throws(() => commandTargets({ ...spec, examples: ["demo", { file: "a", run: "true" }] }),
    /examples\[1\].*run.*boolean/);
  assert.throws(() => commandTargets({ "copy <src-file> [dest] [tags...]": {
    call: "$copy", example: { srcFile: "a", tags: ["tag"] },
  } }), /example.*dest/);
});

test("生成与字面命令同名的示例时，分隔符保留默认签名", async () => {
  const collision = {
    commands: { "<file> [--run]": "$run", models: "$list" },
    examples: [{ file: "models", run: true }],
  };
  assert.deepEqual(helpExamples(await noCall(["--help=cli"], 0, collision)), ["jr tools.md --run -- models"]);
  await check(collision, ["models"], "$list", {});
  await check(collision, ["--run", "--", "models"], "$run", { file: "models", run: true });
});

test("示例相对命令根展开，块标量末尾换行不额外分段", async () => {
  const title = await runCommand(name, {
    "title format <text>": {
      call: "$format", help: "保留第一段。\n\n保留第二段。\n",
      examples: ["title format X", "{cli} Y"],
    },
  }, ["title", "format", "--help"], echo);
  assert.equal(title.exitCode, 0, title.stderr);
  assert.deepEqual(helpExamples(title.stdout), ["tools.md title format X", "tools.md title format Y"]);
  assert.match(title.stdout, /保留第一段。\n\n保留第二段。\n\n选项：/);
});

test("非法参数和声明不调用动作，区分帮助与用法错误", async () => {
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
  assert.match(await noCall(["--help"], 2, { ...spec, aliases: ["t"] }), /根命令.*aliases/);
});

test("签名中的必填选项必须提供，字段转换为驼峰名", async () => {
  const upload = { "add <file> --out-dir <path> [--dry-run]": "$add" };
  await check(upload, ["add", "a", "--out-dir=a b", "--dry-run"], "$add", { file: "a", outDir: "a b", dryRun: true });
  assert.match(await noCall(["add", "a"], 2, upload), /--out-dir/);
});

test("终端结果保留所有输出及退出码，文本与 JSON 分别编码，执行错误交给 stderr", async () => {
  const terminal = { stdout: "已删除", stderr: "警告\n", exitCode: 3 };
  assert.deepEqual(await runCommand(name, { ...forward, output: "terminal" }, ["run", "x", "-h"], async () => ({ ...terminal })), terminal);
  let removed: unknown;
  assert.deepEqual(await runCommand(name, spec, ["models", "remove", "A", "B"], async (_, input) => {
    removed = input;
    return { ...terminal };
  }), terminal);
  assert.deepEqual(removed, { model: ["A", "B"], count: 2, verbose: false });
  const text = async () => "A\n";
  assert.deepEqual(await runCommand(name, spec, ["models", "list"], text), { stdout: "A\n", stderr: "", exitCode: 0 });
  assert.deepEqual(await runCommand(name, { list: { call: "$list", output: "json" } }, ["list"], text),
    { stdout: '"A\\n"\n', stderr: "", exitCode: 0 });
  assert.deepEqual(await runCommand(name, spec, ["models", "list"], async () => { throw new Error("读取失败"); }),
    { stdout: "", stderr: "读取失败\n", exitCode: 1 });
});
