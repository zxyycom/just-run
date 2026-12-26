// node tests/projects/capabilities.integration.ts [--plugin <目录名> ...] | [count] [transform] [package]
// 默认按开发清单只读检查；显式选择动作示例时才执行。package 还需 pnpm、Bun 和 tar。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, copyFile, glob, mkdir, mkdtempDisposable, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkProjectExamples, verifyActionExample } from "../../plugins/declarations/examples.ts";
import { readProjectDefinition } from "../../plugins/project/manifest.ts";
import { object } from "../../plugins/contracts/model.ts";
import { developmentPlugins } from "../../scripts/dev-plugins.ts";
import { helpExamples } from "../support/help.ts";

const { values, positionals } = parseArgs({
  options: { plugin: { type: "string", multiple: true } },
  allowPositionals: true,
});
const selected = new Set(positionals);
if (values.plugin && selected.size) throw new Error("--plugin 仅用于声明扫描");
for (const id of selected) if (!["count", "transform", "package"].includes(id)) throw new Error("未知验收用例：" + id);
const root = resolve(import.meta.dirname, "../..");
await using lab = await mkdtempDisposable(join(tmpdir(), "jr capabilities-"));
const at = (name: string) => join(lab.path, name);
const home = process.env.JR_HOME = at("home");
if (!selected.size) {
  const { requested, excluded } = developmentPlugins(values.plugin);
  const pending = new Set(requested.map(name => join("plugins", name, "jr.yaml")));
  let projects = 0, entries = 0;
  // 这些示例依赖消费项目提供的动作；真实绑定由各自的组合测试验证。
  const supplied = new Map([
    [join("plugins", "cli", "jr.yaml"), ["input", "greet"]],
    [join("plugins", "extensions", "system-one", "jr.yaml"), ["offline"]],
  ]);
  for await (const file of glob(["jr.yaml", "plugins/**/jr.yaml", "examples/**/jr.yaml"], {
    // mdpeek 使用方需要外部发行版，安装后由 tests/integrations/mdpeek.integration.ts 检查。
    cwd: root, exclude: ["**/node_modules/**", "**/dist/**", "**/.local/**", "**/feed/**", "examples/mdpeek/reader/jr.yaml",
      ...excluded.map(name => `plugins/${name}/**`)],
  })) {
    const project = await readProjectDefinition(join(root, file));
    entries += await checkProjectExamples(project, supplied.get(file));
    pending.delete(file);
    projects++;
  }
  assert.equal(pending.size, 0, "未检查到点名的插件清单：" + [...pending].join("、"));
  assert(entries > 0, "没有找到可检查的公开入口");
  console.log("只读检查通过：" + projects + " 个项目，" + entries + " 个公开入口");
} else {
  const author = at("author");
  await mkdir(author);
  for (const file of ["jr.yaml", "text.mjs", "count.yaml"]) await copyFile(join(root, "examples/command-tree", file), join(author, file));
  const notebook = await readProjectDefinition(join(author, "jr.yaml"));
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_HOME: home, HOME: lab.path, USERPROFILE: lab.path,
    TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
    XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"), PNPM_HOME: at("pnpm"),
    pnpm_config_offline: "true", pnpm_config_store_dir: at("store"),
  };
  const run = (cwd: string, name: string, args: string[], entry = sourceLauncher) => execFileSync(process.execPath, [entry, ...args], {
    cwd, env: { ...env, JR_INVOKED_AS: name }, encoding: "utf8", windowsHide: true, stdio: "pipe", timeout: 45_000,
  });
  const first = { action: "count", index: 0, expected: 11 };
  if (selected.has("count")) {
    const preview: unknown = JSON.parse(run(author, "global-jr", ["preview", "count.yaml"]));
    assert(Array.isArray(preview) && preview.length === 1 && object(preview[0]));
    assert.equal(preview[0].action, first.action);
    assert.deepEqual(preview[0].input, { text: "Quick start" });
    await verifyActionExample(notebook, first);
    await verifyActionExample(notebook, { action: "count", index: 1, expected: 5 });
    await assert.rejects(verifyActionExample(notebook, { ...first, action: "absent" }), /action.absent.examples\[0\].*公开动作/);
    await assert.rejects(verifyActionExample(notebook, { ...first, index: 8 }), /count.examples\[8\].*序号/);
    await assert.rejects(verifyActionExample(notebook, { ...first, expected: "11" }), /count.examples\[0\].expected.*resultSchema/);
    await assert.rejects(verifyActionExample(notebook, { ...first, expected: 12 }), /count.examples\[0\].*expected.*不符/);
    // 只读检查不执行；验收按序号取原始输入，不能解包业务对象的 input 或拿 expected 作断言。
    const sample = { input: [1, 2], expected: false };
    await writeFile(at("probe.yaml"), JSON.stringify({ exports: { actions: {
      count: { module: "./probe.mjs", examples: [null, sample] },
    } } }));
    await writeFile(at("probe.mjs"), `import { appendFileSync } from "node:fs";
      appendFileSync(new URL("calls", import.meta.url), "I");
      export default data => { appendFileSync(new URL("calls", import.meta.url), "C"); return data; };`);
    await writeFile(at("calls"), "");
    const probe = await readProjectDefinition(at("probe.yaml"));
    await checkProjectExamples(probe);
    assert.equal(await readFile(at("calls"), "utf8"), "", "只读检查不能导入或执行示例模块");
    await verifyActionExample(probe, { action: "count", index: 1, expected: sample });
    assert.equal(await readFile(at("calls"), "utf8"), "IC");
    const broken = await readProjectDefinition(notebook.file);
    broken.actions.count = { module: "./text.mjs#count", examples: [{ text: 1 }],
      schema: { type: "object", properties: { text: { type: "string" } } } };
    await assert.rejects(checkProjectExamples(broken), /count.examples\[0\].*text.*schema/);
    broken.cli.notes = { call: "$absent" };
    broken.actions.count = notebook.actions.count;
    await assert.rejects(checkProjectExamples(broken), /cli.notes.call.*absent/);
    broken.cli.notes = { commands: { "show <text>": { call: "$count", examples: [{ text: "" }] } } };
    await assert.rejects(checkProjectExamples(broken), /cli.notes.show.examples\[0\].*text.*schema/);
    broken.cli.notes = { call: "./missing.mjs" };
    await assert.rejects(checkProjectExamples(broken), /cli.notes.*missing.mjs/);
    console.log("count：请求预览、两例长度及入口、序号、输入和预期诊断通过");
  }
  if (selected.has("transform")) {
    await verifyActionExample(notebook, { action: "transform", index: 0, expected: "QUICK START" });
    await verifyActionExample(notebook, { action: "transform", index: 1, expected: "(Quick start)" });
    console.log("transform：同一标题换回调后从大写切换成加括号");
  }
  if (selected.has("package")) {
    const app = at("app");
    const catalog = at("catalog");
    await mkdir(app);
    await mkdir(catalog);
    await writeFile(join(catalog, "jr.yaml"), "plugins: {editor: ../app/jr.yaml}");
    await writeFile(join(author, "README.md"), "笔记工具");
    await appendFile(join(author, "jr.yaml"), "\nresources: [./README.md]\n");
    await writeFile(join(author, "package.json"), JSON.stringify({ name: "notebook", version: "1.0.0", files: ["jr.yaml", "text.mjs"] }));
    await writeFile(join(app, "package.json"), '{"name":"reader","private":true}');
    const samples = [{ text: "Quick start" }, { text: "  Notes  " }];
    function info(cwd: string, name: string, ...args: string[]) {
      const entry: unknown = JSON.parse(run(cwd, "global-jr", ["plugin", "info", name, "--project", ".", ...args]));
      assert(object(entry));
      return entry;
    }
    assert.deepEqual(info(author, "count", "--kind", "action").examples, samples);
    function check(cwd: string, name: string, path: string[]) {
      const command = [name, ...path];
      const entry = info(cwd, name, "--path", path.join(" "));
      assert.partialDeepStrictEqual(entry.declaration, { name: "notes", project: "notebook", path: ["count"] });
      assert.deepEqual(entry.examples, samples);
      assert.deepEqual(helpExamples(run(cwd, "jr", [...command, "--help"])), samples);
      assert.deepEqual(helpExamples(run(cwd, "jr", [...command, "--help=cli"])), samples.map(({ text }) =>
        ["jr", ...command, '"' + text + '"'].join(" ")));
      assert.equal(JSON.parse(run(cwd, "jr", [...command, samples[first.index].text])), first.expected);
    }
    check(author, "notes", ["count"]);
    const consumer = (book: unknown, exported?: unknown) => writeFile(join(app, "jr.yaml"), JSON.stringify({
      plugins: { book }, exports: exported,
    }));
    function from(cwd: string, ...command: string[]) {
      return JSON.parse(run(cwd, "global-jr", ["project", "run", "--project", ".", ...command, "count", samples[1].text]));
    }
    async function checkConsumer(book: unknown) {
      const project: unknown = JSON.parse(run(app, "global-jr", ["project", "info", "book", "--project", "."]));
      assert(object(project) && object(project.documentation) && typeof project.documentation.entry === "string");
      assert.equal(await readFile(project.documentation.entry, "utf8"), "笔记工具");
      assert.equal(from(app, "book", "notes"), 5);
      assert.deepEqual(JSON.parse(run(app, "global-jr", ["plugin", "list", "--project", "."])), []);
      assert.throws(() => info(catalog, "book.notes", "--alias", "editor"), { status: 1, stdout: "", stderr: /book\.notes/ });
      await consumer(book, { cli: { docs: { commands: { peek: "book#cli/notes" } } } });
      check(app, "docs", ["peek", "count"]);
      assert.deepEqual(info(catalog, "docs", "--alias", "editor", "--path", "peek count").examples, samples);
      assert.equal(from(catalog, "editor", "docs", "peek"), 5);
      assert.throws(() => from(catalog, "editor", "book.notes"), { status: 1, stdout: "", stderr: /book\.notes/ });
      assert.throws(() => info(catalog, "book.count", "--alias", "editor"), { status: 1, stdout: "", stderr: /book\.count/ });
    }
    const source = "../author/jr.yaml";
    await consumer(source);
    await checkConsumer(source);
    run(author, "global-jr", ["pack", "../notebook.tgz"]);
    run(author, "global-jr", ["build", "../out"]);
    await rename(author, at("retired"));
    const installed = { package: "notebook" };
    await consumer(installed);
    run(app, "global-jr", ["add", "../notebook.tgz", "--project", "."]);
    await checkConsumer(installed);
    const count = info(app, "count", "--alias", "book");
    assert.equal(count.name, "book.count");
    assert.equal(count.defaultAction, "count");
    assert.deepEqual(count.examples, samples);
    if (selected.has("transform")) {
      const route = info(app, "transform", "--alias", "book");
      assert.equal(route.name, "book.transform");
      assert.deepEqual(route.callbacks, { "/via": { schema: { type: "string" }, resultSchema: { type: "string" } } });
      const text = " Quick start ";
      assert.deepEqual(route.examples, [{ text, via: { $upper: {} } }, { text, via: { $bracket: {} } }]);
      for (const [step, expected] of [["upper", "QUICK START"], ["bracket", "(Quick start)"]]) {
        const request = { run: { ["$" + route.name]: { text, via: { ["$book." + step]: {} } } } };
        await writeFile(join(app, step + ".json"), JSON.stringify(request));
        assert.deepEqual(JSON.parse(run(app, "global-jr", ["run", step + ".json"])), [{ id: "default", result: expected }]);
      }
    }
    const entry = at("out/notes.mjs");
    const report: unknown = JSON.parse(await readFile(at("out/build.json"), "utf8"));
    assert(object(report) && object(report.files) && object(report.files["notes.mjs"]));
    const { inputs } = report.files["notes.mjs"];
    assert(Array.isArray(inputs) && inputs.includes("text.mjs"));
    for (const path of inputs) {
      assert.equal(typeof path, "string");
      assert.doesNotMatch(path, /(?:^|\/)(?:typescript|plugins\/declarations)\//);
    }
    assert.deepEqual(helpExamples(run(lab.path, "notes", ["count", "--help"], entry)), samples);
    assert.equal(JSON.parse(run(lab.path, "notes", ["count", samples[first.index].text], entry)), first.expected);
    console.log("package：源码与本地插件包的逐层挂载、文档、帮助和计数一致，独立命令可脱离作者目录");
  }
}
