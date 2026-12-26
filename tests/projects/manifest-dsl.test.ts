import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "node:path";
import { bindingOptions } from "@just-run/actions/read";
import type { Json } from "@just-run/contracts";
import { readAll, readManifest } from "@just-run/declarations/manifest";
import { commandFragment, entryFields, expandFields, expandManifest, manifestReferences } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import { expand } from "@just-run/dsl/request";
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

test("额度名碰巧叫 help 或 default 时仍展开额度引用", () => {
  const quota = { $ref: "#/defs/amount" };
  assert.deepEqual(expandManifest({
    defs: { amount: 2 }, limits: { help: quota }, plugins: { read: { module: "./read.mjs", uses: { default: quota } } },
  }), { limits: { help: 2 }, plugins: { read: { module: "./read.mjs", uses: { default: 2 } } } });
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
});

test("点查沿用外部片段的路径、合并分组和引用判环，不访问其余同级声明", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("parts/spec.yaml", { read: { module: "./read.mjs" } });
  const doc: Json = {
    defs: { cycle: "$/defs/cycle" },
    exports: { actions: { $merge: [
      { read: { description: "first" }, bad: "$/defs/cycle" },
      { $merge: [{ read: "old.mjs" }, { read: "parts/spec.yaml#/read" }] },
    ] } },
  };
  const fields = entryFields(doc, file("jr.yaml"), [], ["actions"]);
  const actions = (fields.exports as { actions: Record<string, Json> }).actions;
  assert.deepEqual(Object.keys(actions), ["read", "bad"]);
  assert.throws(() => actions.bad, /循环引用/);
  const first = actions.read;
  assert.deepEqual(first, { description: "first", module: "./parts/read.mjs" });
  assert.strictEqual(actions.read, first);
  assert.throws(() => expandManifest(doc, file("jr.yaml")), /循环引用/);
});

test("只为选中分支计量，多字段共用同一份展开预算", () => {
  const action = { $merge: Array<string>(50).fill("$/defs/large") };
  const doc = {
    defs: { large: { help: "x".repeat(180_000) } },
    plugins: { local: action },
    exports: { cli: { tool: action } },
  };
  assert.deepEqual(expandFields(doc, "jr.yaml", ["plugins"]), { plugins: { local: doc.defs.large } });
  assert.deepEqual(expandFields(doc, "jr.yaml", [], ["cli"]), { exports: { cli: { tool: doc.defs.large } } });
  assert.throws(() => expandFields(doc, "jr.yaml", ["plugins"], ["cli"]), /展开超限/);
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
