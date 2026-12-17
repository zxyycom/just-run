// 在 Just Run 仓根目录运行：node workflows/manifest-dsl.ts
import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expandManifest, readDocument, readManifest } from "../src/config.ts";
import { readProjectDefinition } from "../src/manifest.ts";
import { expand } from "../src/request.ts";

await using dir = await mkdtempDisposable(join(tmpdir(), "jr-manifest-dsl-"));
const file = join(dir.path, "jr.yaml");
// 额度名与帮助、选项字段同名时，额度值仍是可引用的普通数据。
const quota = { $ref: "#/defs/amount" };
assert.deepEqual(expandManifest({
  defs: { amount: 2 }, limits: { help: quota }, plugins: { read: { module: "./read.mjs", uses: { default: quota } } },
}), { limits: { help: 2 }, plugins: { read: { module: "./read.mjs", uses: { default: 2 } } } });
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

// 别名、显式引用和简写按同一文档的指针解析，包含 defs 以外的路径。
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
await assert.rejects(readProjectDefinition(file, cycle), /jr\.yaml.*\/defs\/b.*循环/);
assert.throws(() => expandManifest({ defs: { unused: { $ref: "other.yaml" } } }), /\/defs\/unused.*文档内/);
assert.throws(() => expandManifest({ defs: { unused: "$/defs/missing" } }), /\/defs\/unused.*不存在/);
const repeated = Array<string>(101).fill("$/defs/large");
assert.throws(() => expandManifest({
  defs: { large: { help: "x".repeat(180_000) } },
  exports: { cli: { tool: { $merge: repeated } } },
}), /展开超限/);

// 横向增补命令不能把每一项变成一层递归，挂载和本地命令仍按原顺序等待选版。
const tables: (string | Record<string, string>)[] = ["pkg#cli", { one: "$run" }, { two: "$other" }];
assert.deepEqual(expandManifest({
  exports: { cli: { tool: { $merge: tables.map(commands => ({ commands })) } } },
}), { exports: { cli: { tool: { commands: { $merge: tables } } } } });

// 同一模板在槽位中是整体替换的调用，在普通字段中仍是递归合并的数据。
const [task] = expand({
  defs: { base: { $first: "$/defs/base" } },
  run: { $outer: { slot: { $ref: "#/defs/base" }, data: { $ref: "#/defs/base" } } },
  variants: { edit: { slot: { $second: {} }, data: { $second: {} } } },
}, new Map([["outer", { slots: ["/slot"] }]]));
assert.deepEqual(task.input, { slot: { $second: {} }, data: { $first: "$/defs/base", $second: {} } });
assert.equal(task.sources["/data/$first"], "/defs/base/$first");
assert.equal(task.sources["/slot/$second"], "/variants/edit/slot/$second");
assert(!("/slot/$first" in task.sources));
console.log("清单引用、同名动作、文本与 Schema 隔离、循环与预算、请求槽位与来源通过");
