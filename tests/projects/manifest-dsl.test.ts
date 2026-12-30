import assert from "node:assert/strict";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { bindingOptions } from "@just-run/actions/read";
import { object, type Json } from "@just-run/contracts";
import { readActions, readAll, readEntries, readManifest } from "@just-run/declarations/manifest";
import { entryFields, expandFields, expandManifest, manifestReferences } from "@just-run/dsl";
import { expand } from "@just-run/dsl/request";
import { readDependencies } from "@just-run/sources/dependencies";
import { projectWorkspace } from "../support/workspace.ts";

test("根和 exports 的合并只展开选中分支，跨文件动作保留原声明路径", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = file("jr.yaml");
  await put("parts/entries.yaml", `defs:
  api:
    actions: {count: {module: ./run.mjs#count}}
    cli: {notes: ./missing.yaml#/commands}
exports:
  $merge:
    - $/defs/api
    - actions: {count: {schema: ./types.json#/input}}
version: $/missing
`);
  await put("parts/types.json", { input: { type: "string" } });
  const doc: Json = { $merge: [
    { $ref: "./parts/entries.yaml" },
    { exports: { actions: { count: { description: "计数" } } } },
  ] };
  assert.deepEqual(expandFields(doc, path, [], ["actions"]), { exports: { actions: {
    count: { module: "./parts/run.mjs#count", schema: { type: "string" }, description: "计数" },
  } } });
  assert.throws(() => expandFields(doc, path, [], ["cli"]), /cli.*missing\.yaml/);
  assert.throws(() => expandFields(doc, path, ["version"]), /version.*不存在/);
});

test("点查可从未选字段取值，完整检查还拒绝未用或被覆盖的坏定义", async () => {
  const doc = {
    defs: { unused: "$/missing" }, templates: { source: "./local.mjs#run" },
    exports: { actions: { run: "$/templates/source" }, cli: { run: "$run" } },
  };
  assert.deepEqual(expandFields(doc, "jr.yaml", [], ["actions", "cli"]), {
    exports: { actions: { run: "./local.mjs#run" }, cli: { run: "$run" } },
  });
  assert.throws(() => expandManifest(doc), /\/defs\/unused.*不存在/);
  doc.exports.actions.run = "$/defs/unused";
  assert.throws(() => expandFields(doc, "jr.yaml", [], ["actions"]), /\/defs\/unused.*不存在/);
  const badTable = { defs: ["./local.mjs"], name: "notes", plugins: { run: "$/defs/0" } };
  assert.deepEqual(expandFields(badTable, "jr.yaml", ["name"]), { name: "notes" });
  assert.throws(() => expandFields(badTable, "jr.yaml", ["plugins"]), /\/defs.*对象/);

  const cycle = { defs: { a: "$/defs/b", b: { $ref: "#/defs/a" } }, exports: { cli: { tool: "$/defs/a" } } };
  await assert.rejects(readAll("jr.yaml", cycle), /jr\.yaml.*\/defs\/b.*循环.*#\/defs\/a/);
  assert.throws(() => expandManifest({ defs: { unused: { $ref: "other.yaml" } } }), /\/defs\/unused.*文档内/);
  const bad = { commands: { go: { call: "$/missing" } } };
  assert.throws(() => expandManifest({ defs: { unused: bad } }), /\/commands\/go\/call.*不存在/);
  assert.throws(() => expandManifest({ exports: { cli: { tool: { $merge: [bad, "$run"] } } } }), /\/commands\/go\/call.*不存在/);
});

test("顶层和绑定的附加数据不展开；同名额度与槽位按声明解释并追踪来源", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("parts/base.json", { run: { module: "./run.mjs", slots: { $ref: "#/inputs" } }, inputs: ["/text"] });
  const quota = { $ref: "#/defs/amount" };
  const extra = { item: quota, patch: { $merge: [quota] }, file: "./unused.yaml#/data" };
  const spec = { $merge: ["./parts/base.json#/run", { extra, uses: { default: quota } }] };
  const doc = {
    defs: { amount: 2 }, extra, limits: { help: quota, default: quota },
    plugins: { local: spec }, exports: { actions: { run: spec } },
  };
  const raw = structuredClone(extra);
  const action = { module: "./parts/run.mjs", slots: ["/text"], extra: raw, uses: { default: 2 } };
  const data = new Set([join("parts", "base.json")]);
  assert.deepEqual(manifestReferences(doc, file("jr.yaml")), {
    value: { extra: raw, limits: { help: 2, default: 2 }, plugins: { local: action }, exports: { actions: { run: action } } },
    files: new Map([["/plugins/local", data], ["/exports/actions/run", data]]),
  });
});

test("依赖和入口摘要先选字段，枚举名称不读取其他动作，查看详情才展开契约", async t => {
  const { file, put } = await projectWorkspace(t);
  const path = file("jr.yaml");
  await put("parts/base.yaml", { module: "./book/jr.yaml", version: "./version.json#/value", schema: "./lost.yaml#/input" });
  await put("parts/version.json", { value: "2.3.4" });
  const reads: string[] = [];
  const inline = {
    description: "读取",
    get schema() { reads.push("schema"); return false; },
  };
  const entry = { $merge: ["./parts/base.yaml#", inline] };
  const doc = {
    plugins: { book: entry },
    exports: { actions: {
      get unused() { reads.push("unused"); return "./unused.mjs"; },
      run: entry,
    } },
  };
  assert.equal((await readDependencies(path, doc)).refs.book, "./parts/book/jr.yaml");
  const keys = ["description", "version"];
  for (const source of [await readActions(path, doc, [], keys), await readEntries(path, doc, keys)]) {
    assert.deepEqual(Object.keys(source.actions).sort(), ["run", "unused"]);
    assert.deepEqual(source.actions.run, { description: "读取", version: "2.3.4" });
  }
  const details = await readActions(path, doc);
  assert.deepEqual(reads, []);
  assert.throws(() => details.actions.run, /lost\.yaml/);
  const conflict: Json = { $merge: [{ package: "book" }, { description: "额外字段" }] };
  await assert.rejects(readDependencies(path, { plugins: { book: conflict } }), /package 只允许/);
});

test("显式命令旁的附加字段不展开，同名内联命令与原生参数仍可引用", () => {
  const extra = "$/defs/target";
  const cli: Json = {
    merged: { $merge: [{ extra }, { module: "./task.ts" }] },
    program: { native: "tool", args: "$/defs/args", extra },
    group: { commands: { go: { call: "$/defs/target", extra } }, extra },
    inline: { extra, child: { module: extra, native: extra } },
  };
  const defs = { target: "$run", args: ["--fast"] };
  assert.deepEqual(expandManifest({ defs, exports: { cli } }), { exports: { cli: {
    merged: { module: "./task.ts", extra },
    program: { native: "tool", args: ["--fast"], extra },
    group: { commands: { go: { call: "$run", extra } }, extra },
    inline: { extra: "$run", child: { module: "$run", native: "$run" } },
  } } });
});

test("合并替换数组与整个 Schema；命令名可展开，帮助、示例和选项默认值保留原文", () => {
  const token = "$/defs/entry";
  const schema = { $ref: "#/$defs/item", $defs: { item: { type: "string" } } };
  const doc: Json = {
    defs: {
      "base/~": { module: "./read.mjs", slots: ["/old"], schema: { title: "old" } },
      read: "./shadow.mjs", entry: { call: "$read" },
    },
    exports: {
      actions: { read: { $merge: [
        { $ref: "#/defs/base~1~0" }, { slots: ["/new"], schema: structuredClone(schema) },
      ] } },
      cli: { tool: {
        help: token, example: token, options: { format: { default: token } },
        commands: { help: token, schema: token },
      } },
    },
  };
  assert.deepEqual(expandManifest(doc), { exports: {
    actions: { read: { module: "./read.mjs", slots: ["/new"], schema } },
    cli: { tool: {
      help: token, example: token, options: { format: { default: token } },
      commands: { help: { call: "$read" }, schema: { call: "$read" } },
    } },
  } });
});

test("外置清单按原文件解析模块和契约，不改写挂载，拒绝越界、环路与非法路径", async t => {
  const { file, put, path } = await projectWorkspace(t);
  const manifest = file("jr.yaml");
  await put("package.json", { version: "1.2.3" });
  await put("parts/result.yaml", "type: number");
  await put("parts/data.yml", `version: ../package.json#/version
cycle: ../jr.yaml#/version
outputs: [false]
action:
  module: ./impl.mjs#run
  resultSchema: $/outputs/0
  callbacks: {/send: {resultSchema: ./result.yaml}}
menu:
  script: {module: ./start}
  view: book#cli/view.ts
  heading: book#/defs/title.mjs
  tools:
    commands:
      show: kit.mjs#cli/show
      local: ./read.mjs#cli
`);
  const owner = await readAll(manifest, {
    version: "./parts/data.yml#/version", description: "版本 ./package.json#/version",
    exports: { actions: { read: "./parts/data.yml#/action" }, cli: "./parts/data.yml#/menu" },
  });
  assert.equal(owner.version, "1.2.3");
  assert.equal(owner.description, "版本 ./package.json#/version");
  assert.deepEqual(owner.cli, {
    script: { module: "./parts/start" }, view: "book#cli/view.ts", heading: "book#/defs/title.mjs",
    tools: { commands: { show: "kit.mjs#cli/show", local: "./parts/read.mjs#cli" } },
  });
  const action = owner.actions.read;
  assert(object(action));
  assert.equal(action.module, "./parts/impl.mjs#run");
  assert.equal(action.resultSchema, false);
  assert.deepEqual(bindingOptions(action, path, "read").callbacks?.["/send"].resultSchema, { type: "number" });

  const version = (ref: string) => readManifest(manifest, { version: ref });
  await assert.rejects(version("./parts/data.yml#/cycle"), /循环引用.*data\.yml#\/cycle/);
  await assert.rejects(version("./package.json#/missing"), /version.*package\.json.*不存在/);
  await assert.rejects(version("../package.json#/version"), /version.*超出项目/);
  await assert.rejects(version("./impl.mjs#/version"), /version.*JSON.*YAML/);
  await assert.rejects(version("https://fixture.invalid/pkg.json#/version"), /项目内/);
  await symlink(file("parts"), file("link"), "junction");
  await assert.rejects(version("./link/data.yml#/version"), /链接/);
  assert.throws(() => bindingOptions({ schema: "../input.json" }, path, "read"), /read.schema.*超出项目/);
  assert.throws(() => expand({ run: { $a: { $ref: "./package.json#/version" } } }, new Map()), /文档内/);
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
  const select = async () => (await readActions(file("jr.yaml"), doc, [], ["description", "module"])).actions;
  const actions = await select();
  assert.throws(() => actions.bad, /循环引用/);
  assert.throws(() => actions.outside, /超出项目/);
  assert.deepEqual(actions.read, { description: "first", module: "./parts/read.mjs" });
  await put("parts/spec.yaml", { ...spec, write: "./new.mjs" });
  assert.equal(actions.write, "./parts/write.mjs");
  assert.equal((await select()).write, "./parts/new.mjs");
});

test("只为选中分支计量，多字段共用同一份展开预算", () => {
  const help = "x".repeat(180_000);
  const action = { $merge: Array<string>(50).fill("$/defs/large") };
  const doc = {
    defs: { large: { help } },
    plugins: { local: action },
    exports: { cli: { tool: action }, actions: { first: action, second: action } },
  };
  assert.deepEqual(expandFields(doc, "jr.yaml", ["plugins"]), { plugins: { local: { help } } });
  assert.deepEqual(expandFields(doc, "jr.yaml", [], ["cli"]), { exports: { cli: { tool: { help } } } });
  assert.throws(() => expandFields(doc, "jr.yaml", ["plugins"], ["cli"]), /展开超限/);
  const fields = entryFields(doc, "jr.yaml", [], ["actions"], { actions: ["help"] });
  assert(object(fields.exports) && object(fields.exports.actions));
  const actions = fields.exports.actions;
  // 重读同一入口不重复扣预算，另一个入口仍须计量。
  assert.deepEqual([actions.first, actions.first], [{ help }, { help }]);
  assert.throws(() => actions.second, /展开超限/);
});

test("本地命令与挂载表的横向增补保留合并顺序，选版前不展开挂载", () => {
  const tables: Json[] = ["pkg#cli", { one: "$run" }, { two: "$other" }];
  assert.deepEqual(expandManifest({
    exports: { cli: { tool: { $merge: tables.map(commands => ({ commands })) } } },
  }), { exports: { cli: { tool: { commands: { $merge: ["pkg#cli", { one: "$run" }, { two: "$other" }] } } } } });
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
