import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "node:path";
import { bindingOptions } from "@just-run/actions/read";
import type { Json } from "@just-run/contracts";
import { deliveryDefinition, readActions, readAll, readCommands, readEntries, readManifest } from "@just-run/declarations/manifest";
import { commandFragment, entryFields, expandFields, expandManifest, manifestReferences } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import { expand } from "@just-run/dsl/request";
import { readDependencies } from "@just-run/sources/dependencies";
import { projectWorkspace } from "../support/workspace.ts";

test("在根和 exports 的合并、跨文件引用中只展开点名的分支", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = file("jr.yaml");
  await put("parts/entries.yaml", `defs:
  impl: {module: ./run.mjs#count, schema: ./types.json#/input}
  api:
    actions: {count: $/defs/impl}
    cli: {notes: ./missing.yaml#/commands}
exports:
  $merge:
    - $/defs/api
    - actions: {count: {callbacks: {/report: {resultSchema: ./report.yaml}}}}
plugins: {other: ../other/jr.yaml}
version: $/missing
`);
  const schema = { $ref: "#/$defs/item", $defs: { item: { default: "$/missing" } } };
  await put("parts/types.json", { input: schema });
  const doc: Json = {
    defs: { name: "notes", unused: { $ref: "#/missing" } },
    $merge: [
      { $ref: "./parts/entries.yaml" },
      { name: "$/defs/name", exports: { actions: { count: { description: "计数" } } } },
    ],
  };
  const actions = { count: {
    module: "./parts/run.mjs#count", schema, description: "计数",
    callbacks: { "/report": { resultSchema: "./parts/report.yaml" } },
  } };
  assert.deepEqual(expandFields(doc, path, ["name", "plugins", "limits"], ["actions"]), {
    name: "notes", plugins: { other: "./other/jr.yaml" }, exports: { actions },
  });
  assert.deepEqual(expandFields(doc, path, ["name"]), { name: "notes" });
  const merged = { get defs(): never { throw new Error("未引用定义"); }, $merge: [{ name: "notes" }] };
  assert.deepEqual(expandFields(merged, path, ["name"]), { name: "notes" });
  assert.deepEqual(expandFields({ $ref: "./missing.yaml" }, path, []), {});
  assert.throws(() => expandFields(doc, path, [], ["cli"]), /cli.*missing\.yaml/);
  assert.throws(() => expandFields(doc, path, ["version"]), /version.*不存在/);
  assert.throws(() => expandManifest(doc, path), /cli.*missing\.yaml/);
});

test("点查可从未选字段取值，坏定义只在用到或完整检查时拒绝", () => {
  const doc = {
    defs: { unused: "$/missing" },
    templates: { source: "./local.mjs#run" },
    exports: { actions: { run: "$/templates/source" }, cli: { run: "$run" } },
  };
  assert.deepEqual(expandFields(doc, "jr.yaml", [], ["actions", "cli"]), {
    exports: { actions: { run: "./local.mjs#run" }, cli: { run: "$run" } },
  });
  assert.throws(() => expandManifest(doc), /\/defs\/unused.*不存在/);
  assert.throws(() => manifestReferences(doc, "jr.yaml"), /\/defs\/unused.*不存在/);
  doc.exports.actions.run = "$/defs/unused";
  assert.deepEqual(expandFields(doc, "jr.yaml", [], ["cli"]), { exports: { cli: { run: "$run" } } });
  assert.throws(() => expandFields(doc, "jr.yaml", [], ["actions"]), /\/defs\/unused.*不存在/);

  const badTable = { defs: ["./local.mjs"], name: "notes", plugins: { run: "$/defs/0" } };
  assert.deepEqual(expandFields(badTable, "jr.yaml", ["name"]), { name: "notes" });
  assert.throws(() => expandFields(badTable, "jr.yaml", ["plugins"]), /\/defs.*对象/);
  assert.throws(() => expandManifest(badTable), /\/defs.*对象/);
});

test("顶层、动作和绑定保留相同的插件数据，仍按声明位置展开额度、槽位并追踪文件", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("parts/base.json", { run: { module: "./run.mjs", slots: { $ref: "#/inputs" } }, inputs: ["/text"] });
  const quota = { $ref: "#/defs/amount" };
  const extra = { item: quota, patch: { $merge: [quota] }, text: "$/defs/amount", file: "./unused.yaml#/data" };
  const spec = { $merge: ["./parts/base.json#/run", { extra, options: quota, uses: { help: quota, default: quota } }] };
  const doc = {
    defs: { amount: 2 }, extra, limits: { help: quota, default: quota },
    plugins: { local: spec }, exports: { actions: { run: spec } },
  };
  const uses = { help: 2, default: 2 };
  const action = { module: "./parts/run.mjs", slots: ["/text"], extra, options: quota, uses };
  const expected = { extra, limits: uses, plugins: { local: action }, exports: { actions: { run: action } } };
  const path = file("jr.yaml");
  const delivered = deliveryDefinition(await readAll(path, doc));
  assert.deepEqual(delivered.plugins.local, action);
  assert.deepEqual(delivered.actions.run, action);
  assert.deepEqual(delivered.doc.extra, extra);
  const data = new Set([join("parts", "base.json")]);
  assert.deepEqual(manifestReferences(doc, path), {
    value: expected, files: new Map([["/plugins/local", data], ["/exports/actions/run", data]]),
  });
});

test("依赖和入口摘要在取属性前选择字段，仍核对绑定键名和合并后的来源", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = file("jr.yaml");
  await put("parts/base.yaml", { module: "./book/jr.yaml", version: "./version.json#/value", schema: "./lost.yaml#/input" });
  await put("parts/version.json", { value: "2.3.4" });
  const inline = {
    description: "读取",
    get schema(): never { throw new Error("不应读取契约"); },
  };
  const doc = {
    defs: { base: "./parts/base.yaml#", bad: "$/missing" },
    plugins: { book: { $merge: ["$/defs/base", inline] } },
    exports: { actions: {
      get unused(): never { throw new Error("不应读取其他动作"); },
      run: { $merge: ["$/defs/base", inline] },
    } },
  };
  const keys = ["description", "version"];
  for (const source of [await readDependencies(path, doc), await readCommands(path, doc)]) {
    assert.equal(source.refs.book, "./parts/book/jr.yaml");
  }
  for (const source of [await readActions(path, doc, [], keys), await readEntries(path, doc, keys)]) {
    assert.equal(source.refs.book, "./parts/book/jr.yaml");
    assert.deepEqual(Object.keys(source.actions), ["unused", "run"]);
    assert.deepEqual(source.actions.run, { description: "读取", version: "2.3.4" });
  }
  const details = await readActions(path, doc);
  assert.throws(() => details.actions.run, /lost\.yaml/);
  const conflict = { $merge: [{ package: "book" }, inline] };
  await assert.rejects(readDependencies(path, { plugins: { book: conflict } }), /package 只允许/);
});

test("显式命令旁的扩展值不展开，同名内联命令和原生参数仍可引用", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("parts/script.yaml", { module: "./task.ts" });
  const extra = { raw: { $ref: "#/defs/msg" }, nested: { $merge: ["$/defs/msg"] }, file: "./missing.yaml#/data" };
  const defs = { msg: "changed", target: "$run", args: ["--fast"], mode: "terminal" };
  const cli = {
    tool: { module: "./task.ts", output: { $ref: "#/defs/mode" }, extra },
    merged: { $merge: [{ extra }, "./parts/script.yaml#"] },
    program: { native: "tool", args: "$/defs/args", extra },
    group: { commands: { go: { call: "$/defs/target", extra } }, extra },
    inline: { extra: "$/defs/target", child: { module: "$/defs/target", native: "$/defs/target" } },
  };
  const { value, files } = manifestReferences({ defs, exports: { cli } }, file("jr.yaml"));
  assert.deepEqual(files, new Map([["/exports/cli/merged", new Set([join("parts", "script.yaml")])]]));
  assert.deepEqual(value, { exports: { cli: {
    tool: { module: "./task.ts", output: "terminal", extra },
    merged: { module: "./parts/task.ts", extra },
    program: { native: "tool", args: ["--fast"], extra },
    group: { commands: { go: { call: "$run", extra } }, extra },
    inline: { extra: "$run", child: { module: "$run", native: "$run" } },
  } } });
});

test("命令与动作引用按声明位置展开，帮助、示例和 Schema 内容不被当作命令或引用", async (t) => {
  const dir = await projectWorkspace(t);
  const file = dir.file("jr.yaml");
  await writeFile(file, `defs:
  common: {format: {type: string, default: $/defs/version}}
  entry: {call: $read}
  local.impl: ./local.mjs#run
  md.read: ./shadow.mjs
  read: ./shadow.mjs
  version: {options: $/defs/common, call: $md.read, help: $/defs/project}
  project:
    commands:
      version: $/defs/version
      read: $read
  'base/~': {module: ./read.mjs, slots: [/old]}
plugins:
  md: ./md/jr.yaml
  local: {$merge: [$/defs/base~1~0, {slots: [/new]}]}
exports:
  actions:
    read:
      $merge:
        - {$ref: '#/defs/base~1~0'}
        - schema: {title: old}
        - schema: {$ref: '#/$defs/item', $defs: {item: {type: string}}}
          callbacks: {'/old': {resultSchema: {$ref: 'other.json'}}}
  cli:
    tool:
      description: $/defs/common
      example: $/defs/project
      commands:
        project: $/defs/project
        direct: $/defs/local.impl
        explicit: {call: $/defs/local.impl}
        compact:
          run <text>: $/defs/local.impl
          default: $/defs/entry
          schema: $/defs/entry
          resultSchema: $/defs/entry
        help:
          $merge: [$/defs/version, {options: {format: {default: json}}}]
`);

  const format = { type: "string", default: "$/defs/version" };
  const version = { options: { format }, call: "$md.read", help: "$/defs/project" };
  assert.deepEqual(await readManifest(file), {
    plugins: { md: "./md/jr.yaml", local: { module: "./read.mjs", slots: ["/new"] } },
    exports: {
      actions: { read: {
        module: "./read.mjs", slots: ["/old"],
        schema: { $ref: "#/$defs/item", $defs: { item: { type: "string" } } },
        callbacks: { "/old": { resultSchema: { $ref: "other.json" } } },
      } },
      cli: { tool: {
        description: "$/defs/common", example: "$/defs/project",
        commands: {
          project: { commands: { version, read: "$read" } },
          direct: "./local.mjs#run",
          explicit: { call: "./local.mjs#run" },
          compact: {
            "run <text>": "./local.mjs#run",
            default: { call: "$read" }, schema: { call: "$read" }, resultSchema: { call: "$read" },
          },
          help: { ...version, options: { format: { type: "string", default: "json" } } },
        },
      } },
    },
  });
  const schema = join(dir.path, "schema.json");
  await writeFile(schema, '{"$ref":"#/defs/item","defs":{"item":{"type":"number"}}}');
  assert.deepEqual(await readDocument(schema), { $ref: "#/defs/item", defs: { item: { type: "number" } } });
});

test("跨文件清单按各自的声明文件解析模块和数据，拒绝越界、环路与非法路径", async (t) => {
  const dir = await projectWorkspace(t);
  const file = dir.file("jr.yaml");
  const sub = join(dir.path, "parts");
  await mkdir(sub);
  await writeFile(join(dir.path, "package.json"), JSON.stringify({
    name: "demo", version: "1.2.3", description: "离线示例", main: "./not-loaded.mjs",
  }));
  await writeFile(join(sub, "data.yml"), `version: ../package.json#/version
command: {call: ./impl.mjs#run}
contracts:
  input:
    $ref: '#/$defs/value'
    $defs: {value: {type: string, default: $/literal}}
  outputs: [false, true]
  via: {schema: $/contracts/input, resultSchema: ./result.yaml}
callbacks: {/send: $/contracts/via}
action:
  module: ./impl.mjs#run
  schema: $/contracts/input
  resultSchema: $/contracts/outputs/0
  callbacks: $/callbacks
cycle: ../jr.yaml#/version
`);
  await writeFile(join(sub, "result.yaml"), "type: number");
  const external = {
    name: "./package.json#/name", version: "./parts/data.yml#/version", description: { $ref: "./package.json#/description" },
    defs: { command: "./parts/data.yml#/command" }, plugins: { other: "../other/jr.yaml" },
    exports: { actions: { read: "./parts/data.yml#/action" }, cli: { demo: "$/defs/command" } },
  };
  const input = { $ref: "#/$defs/value", $defs: { value: { type: "string", default: "$/literal" } } };
  const action = {
    module: "./parts/impl.mjs#run", schema: input, resultSchema: false,
    callbacks: { "/send": { schema: input, resultSchema: "./parts/result.yaml" } },
  };
  const command = { call: "./parts/impl.mjs#run" };
  assert.deepEqual(await readManifest(file, external), {
    name: "demo", version: "1.2.3", description: "离线示例", plugins: { other: "../other/jr.yaml" },
    exports: { actions: { read: action }, cli: { demo: command } },
  });
  assert.deepEqual(commandFragment(external, "#/defs/command", file), command);
  assert.deepEqual(bindingOptions(action, dir.path, "read").callbacks?.["/send"].resultSchema, { type: "number" });
  assert.deepEqual(await readManifest(file, { description: "版本 ./package.json#/version" }), {
    description: "版本 ./package.json#/version",
  });
  await assert.rejects(readManifest(file, { version: "./parts/data.yml#/cycle" }), /循环引用.*data.yml#\/cycle/);
  await assert.rejects(readManifest(file, { version: "./package.json#/missing" }), /version.*package.json.*不存在/);
  await assert.rejects(readManifest(file, { version: "../package.json#/version" }), /version.*超出项目/);
  await assert.rejects(readManifest(file, { version: "./impl.mjs#/version" }), /version.*JSON.*YAML/);
  await assert.rejects(readManifest(file, { version: "https://fixture.invalid/pkg.json#/version" }), /项目内/);
  await symlink(sub, join(dir.path, "link"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(readManifest(file, { version: "./link/data.yml#/version" }), /链接/);
  assert.throws(() => bindingOptions({ schema: "../input.json" }, dir.path, "read"), /read.schema.*超出项目/);
  assert.throws(() => expand({ run: { $a: { $ref: "./package.json#/version" } } }, new Map()), /文档内/);
});

test("外置命令表只换算脚本和模块路径，不改写带扩展名的挂载", async t => {
  const { put } = await projectWorkspace(t);
  await put("parts/menu.yaml", `defs:
  menu:
    script: {module: ./start}
    view: book#cli/view.ts
    heading: book#/defs/title.mjs
    tools:
      commands:
        show: kit.mjs#cli/show
        local: ./read.mjs#cli
`);
  const file = await put("jr.yaml", { exports: { cli: "./parts/menu.yaml#/defs/menu" } });
  assert.deepEqual(await readManifest(file), { exports: { cli: {
    script: { module: "./parts/start" },
    view: "book#cli/view.ts",
    heading: "book#/defs/title.mjs",
    tools: { commands: { show: "kit.mjs#cli/show", local: "./parts/read.mjs#cli" } },
  } } });
});

test("简写与 JSON Pointer 允许引用 defs 以外的路径，循环和无效的未用引用仍拒绝", async () => {
  assert.deepEqual(expandManifest({
    defs: { alias: "$/exports/actions/show" },
    exports: { actions: { show: "./show.mjs#show" } },
    plugins: { first: "$/defs/alias", second: { $ref: "#/exports/actions/show" } },
  }), {
    exports: { actions: { show: "./show.mjs#show" } },
    plugins: { first: "./show.mjs#show", second: "./show.mjs#show" },
  });
  const cycle = { defs: { a: { command: "$/defs/b" }, b: { $ref: "#/defs/a" } }, exports: { cli: { tool: "$/defs/a" } } };
  assert.throws(() => expandManifest(cycle), /\/defs\/b.*循环.*#\/defs\/a/);
  await assert.rejects(readAll("jr.yaml", cycle), /jr\.yaml.*\/defs\/b.*循环/);
  assert.throws(() => expandManifest({ defs: { unused: { $ref: "other.yaml" } } }), /\/defs\/unused.*文档内/);
  assert.throws(() => expandManifest({ defs: { unused: "$/defs/missing" } }), /\/defs\/unused.*不存在/);
  const bad = { commands: { go: { call: "$/missing" } } };
  assert.throws(() => expandManifest({ defs: { unused: bad } }), /\/commands\/go\/call.*不存在/);
  assert.throws(() => expandManifest({ exports: { cli: { tool: { $merge: [bad, "$run"] } } } }), /\/commands\/go\/call.*不存在/);
});

test("同轮点查复用外部片段，保留路径、合并分组和引用判环", async t => {
  const { file, put } = await projectWorkspace(t);
  const spec = { read: { module: "./read.mjs" }, write: "./write.mjs" };
  await put("parts/spec.yaml", spec);
  const doc: Json = {
    defs: { table: { read: { description: "first" }, bad: "$/defs/table", outside: { module: "../out.json#/impl" } } },
    exports: { actions: { $merge: [
      "$/defs/table",
      { $merge: [{ read: "old.mjs" }, { read: "parts/spec.yaml#/read", write: "parts/spec.yaml#/write" }] },
    ] } },
  };
  function select() {
    const fields = entryFields(doc, file("jr.yaml"), [], ["actions"], { actions: ["description", "module"] });
    return (fields.exports as { actions: Record<string, Json> }).actions;
  }
  const actions = select();
  assert.deepEqual(Object.keys(actions), ["read", "bad", "outside", "write"]);
  assert.throws(() => actions.bad, /循环引用/);
  assert.throws(() => actions.outside, /超出项目/);
  assert.deepEqual(actions.read, { description: "first", module: "./parts/read.mjs" });
  await put("parts/spec.yaml", { ...spec, write: "./new.mjs" });
  assert.equal(actions.write, "./parts/write.mjs");
  assert.equal(select().write, "./parts/new.mjs");
  assert.throws(() => expandManifest(doc, file("jr.yaml")), /循环引用/);
});

test("只为选中分支计量，多字段共用同一份展开预算", () => {
  const action = { $merge: Array<string>(50).fill("$/defs/large") };
  const doc = {
    defs: { large: { help: "x".repeat(180_000) } },
    plugins: { local: action },
    exports: { cli: { tool: action }, actions: { first: action, second: action } },
  };
  assert.deepEqual(expandFields(doc, "jr.yaml", ["plugins"]), { plugins: { local: doc.defs.large } });
  assert.deepEqual(expandFields(doc, "jr.yaml", [], ["cli"]), { exports: { cli: { tool: doc.defs.large } } });
  assert.throws(() => expandFields(doc, "jr.yaml", ["plugins"], ["cli"]), /展开超限/);
  const fields = entryFields(doc, "jr.yaml", [], ["actions"], { actions: ["help"] });
  const actions = (fields.exports as { actions: Record<string, Json> }).actions;
  // 重读同一入口不重复扣预算，另一个入口仍须计量。
  assert.deepEqual([actions.first, actions.first], [doc.defs.large, doc.defs.large]);
  assert.throws(() => actions.second, /展开超限/);
  assert.throws(() => expandManifest(doc), /展开超限/);
});

test("本地命令与挂载表的横向增补保留合并顺序，选版前不展开挂载", () => {
  const tables: (string | Record<string, string>)[] = ["pkg#cli", { one: "$run" }, { two: "$other" }];
  assert.deepEqual(expandManifest({
    exports: { cli: { tool: { $merge: tables.map(commands => ({ commands })) } } },
  }), { exports: { cli: { tool: { commands: { $merge: tables } } } } });
});

test("请求中的 $/ 字符串保持原文，同一引用只在声明的槽位中整体换掉调用", () => {
  const [task] = expand({
    defs: { base: { $first: "$/defs/base" } },
    run: { $outer: { slot: { $ref: "#/defs/base" }, data: { $ref: "#/defs/base" } } },
    variants: { edit: { slot: { $second: {} }, data: { $second: {} } } },
  }, new Map([["outer", { slots: ["/slot"] }]]));
  assert.deepEqual(task.input, { slot: { $second: {} }, data: { $first: "$/defs/base", $second: {} } });
  assert.equal(task.sources["/data/$first"], "/defs/base/$first");
  assert.equal(task.sources["/slot/$second"], "/variants/edit/slot/$second");
  assert(!("/slot/$first" in task.sources));
});
