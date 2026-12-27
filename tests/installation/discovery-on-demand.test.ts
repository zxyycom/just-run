import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { rename, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { entrySummaries, listEntries } from "@just-run/declarations/discovery";
import { documentation } from "@just-run/declarations/documentation";
import { selectDependency } from "@just-run/sources/resolve";
import { manageDependencies } from "../../plugins/install/install.ts";
import { queryDependencies, queryEntries } from "../../plugins/manager/discovery.ts";
import { search } from "../../plugins/manager/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("公开摘要按原声明定位，只取动作的说明和版本，保留同名命令", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("studio/jr.yaml", {});
  const reads: string[] = [];
  const contract = {
    module: "./draw.mjs",
    get capabilities() { reads.push("capabilities"); return {}; },
    get schema() { reads.push("schema"); return true; },
    get callbacks() { reads.push("callbacks"); return {}; },
  };
  const doc = {
    name: "studio", version: "1.2.3", description: "画室", plugins: { hidden: contract },
    defs: { base: contract },
    exports: {
      actions: { draw: { $merge: ["$/defs/base", { version: "3.0.0", description: "画图" }] }, other: "./other.mjs" },
      cli: { draw: { call: "$draw" } },
    },
  };
  const base = { provider: "studio", version: "1.2.3", description: "" };
  const actions = [
    { ...base, kind: "action", name: "draw", version: "3.0.0", description: "画图" },
    { ...base, kind: "action", name: "other" },
  ];
  const cli = [{ ...base, kind: "cli", name: "draw" }];
  assert.deepEqual(await entrySummaries(file, doc), { file, projectVersion: "1.2.3", entries: [...actions, ...cli] });
  assert.deepEqual((await entrySummaries(file, doc, "action")).entries, actions);
  assert.deepEqual((await entrySummaries(file, doc, "cli")).entries, cli);
  assert.deepEqual(reads, []);
});

test("挂载只定位绑定；契约片段缺失不挡其他详情，但不放过名称冲突或错误挂载", async t => {
  const { put } = await projectWorkspace(t);
  await put("studio/jr.yaml", {
    name: "studio", version: "1.2.3", plugins: { hidden: { module: "./draw.mjs", schema: "./private.yaml#/input" } },
    exports: {
      actions: { draw: { module: "./draw.mjs", schema: "./types.yaml#/input" }, other: "./draw.mjs" },
      cli: { draw: { call: "$draw", description: "画图" } },
    },
  });
  const plugins = { a: "./studio/jr.yaml" };
  const file = await put("jr.yaml", { name: "app", plugins, exports: { cli: { peek: "a#cli/draw" } } });
  assert.deepEqual(await queryEntries({}, file),
    [{ kind: "cli", name: "peek", provider: "app", version: "local", description: "画图" }]);
  assert.partialDeepStrictEqual(await queryEntries({ name: "peek" }, file),
    { binding: { kind: "action", provider: "studio", action: "draw", version: "1.2.3" } });
  assert.partialDeepStrictEqual(await queryDependencies({ alias: "a" }, file),
    { entries: [{ name: "draw", kind: "action" }, { name: "other" }, { name: "draw", kind: "cli" }] });
  const query = { from: "a", kind: "action" };
  assert.partialDeepStrictEqual(await queryEntries(query, file), [{ name: "draw" }, { name: "other" }]);
  assert.partialDeepStrictEqual(await queryEntries({ ...query, name: "other" }, file), { name: "a.other" });
  await assert.rejects(queryEntries({ ...query, name: "draw" }, file), /types\.yaml/);
  await put("jr.yaml", { plugins, exports: { actions: { "a.draw": "./local.mjs" } } });
  await assert.rejects(queryEntries({}, file), /名称冲突 a\.draw/);
  await put("jr.yaml", { plugins, exports: { cli: { peek: "a#cli/missing" } } });
  await assert.rejects(queryEntries({}, file), /找不到命令 a#cli\/missing/);
});

test("按锁浏览和点查隔离同版其他制品；选中失真的外置契约或脚本仍拒绝", async t => {
  const { put } = await projectWorkspace(t);
  const files = { "tool.mjs": 'throw new Error("不要加载实现");', "out.json": '{"type":"number"}' };
  const artifacts: Record<string, { url: string; sha256: string }> = {};
  for (const [path, data] of Object.entries(files)) {
    await put("feed/" + path, data);
    artifacts[path] = { url: "./" + path, sha256: hash("sha256", data) };
  }
  const version = "1.0.0";
  const draw = { module: "tool.mjs", callbacks: { "/done": { resultSchema: "./out.json" } } };
  const release = await put("feed/jr.yaml", { name: "studio", version, artifacts: { default: artifacts },
    exports: { actions: { draw, other: "tool.mjs" }, cli: { draw: "tool.mjs" } } });
  const from = "a", ref = "./feed/jr.yaml";
  const file = await put("jr.yaml", { plugins: { [from]: ref } });
  await manageDependencies("install", {}, file);
  await manageDependencies("use", { target: release });
  const installed = (await selectDependency(file, from, ref)).file;
  const dir = dirname(installed);
  const output = join(dir, "out.json");
  await rename(output, output + ".missing");
  const base = { provider: "studio", version, description: "" };
  const script = { ...base, name: "draw", kind: "cli" };
  const entries = [{ ...base, name: "draw", kind: "action" }, { ...base, name: "other", kind: "action" }, script];
  assert.deepEqual(await queryEntries({ from }, file), entries);
  assert.deepEqual(await queryEntries({ from, version }, file), entries);
  await assert.rejects(queryEntries({ from, version: "2.0.0" }, file), /未安装/);
  assert.partialDeepStrictEqual(await queryEntries({ from, name: "other" }, file), { name: "a.other", version });
  const action = { from, name: "draw", kind: "action" };
  await assert.rejects(queryEntries(action, file), /out\.json/);
  await assert.rejects(listEntries(installed), /out\.json/);
  await writeFile(output, '{"type":"string"}', { flag: "wx" });
  await assert.rejects(queryEntries(action, file), /out\.json.*摘要不符/);
  const cli = { ...action, kind: "cli" };
  assert.partialDeepStrictEqual(await queryEntries(cli, file), { name: "draw", kind: "cli" });
  await rename(join(dir, "tool.mjs"), join(dir, "lost.mjs"));
  await assert.rejects(queryEntries(cli, file), /tool\.mjs/);
  assert.deepEqual(await queryEntries({ from }, file), entries);
  assert.deepEqual(await queryEntries({}), [script]);
  await assert.rejects(queryEntries({ name: "draw" }), /tool\.mjs/);
});

test("搜索两个发行别名共读一次使用方锁，点查才核对映射资料；旧版不回退到 README", async t => {
  const { put, home, file } = await projectWorkspace(t);
  const plugins = { book: "./feed/book.yaml", old: "./feed/old.yaml" };
  // 本层 book.local 判重也要选取 book，不能在随后列出两个别名时重读使用方锁。
  const app = await put("jr.yaml", { plugins, exports: { actions: { "book.local": "./local.mjs" } } });
  const local = await put("README.md", "项目说明");
  const files = { "read.mjs": "export default () => 1;", "README.md": "未映射", "guide.md": "发行说明" };
  const artifacts: Record<string, { url: string; sha256: string }> = {};
  for (const [path, data] of Object.entries(files)) {
    await put("feed/" + path, data);
    artifacts[path] = { url: "./" + path, sha256: hash("sha256", data) };
  }
  const release = { version: "1.0.0", exports: { actions: { read: "read.mjs" } }, artifacts: { default: artifacts } };
  await put("feed/book.yaml", { ...release, name: "book", documentation: { status: "mapped", entry: "guide.md" } });
  await put("feed/old.yaml", { ...release, name: "old" });
  await manageDependencies("install", {}, app);
  const reads = t.mock.method(fs, "readFile");
  syncBuiltinESMExports();
  t.after(() => {
    reads.mock.restore();
    syncBuiltinESMExports();
  });
  const count = (path: string) => reads.mock.calls.filter(call => call.arguments[0] === path).length;
  const query = { in: dirname(app) };
  const candidates = await search(query);
  assert.deepEqual(new Set(candidates.filter(row => row.kind === "plugin").map(row => row.alias)),
    new Set([undefined, "book", "old"]));
  const rows = candidates.filter(row => row.kind === "action");
  assert.deepEqual(rows.map(row => [row.alias, row.name]), [[undefined, "book.local"], ["book", "read"], ["old", "read"]]);
  assert.equal(count(file("jr.lock")), 1);
  const [own, book, old] = rows;
  const entry = join(dirname(book.file), "guide.md");
  const module = join(dirname(book.file), "read.mjs");
  assert.equal(count(entry), 0);
  assert.equal(count(module), 0);
  await rename(module, module + ".missing");
  const detail = () => queryDependencies({ alias: "book" }, app);
  const mapped = { status: "available", entry };
  assert.partialDeepStrictEqual(await detail(), { documentation: mapped });
  assert(count(entry) > 0);
  // 候选可以交给另一个环境按绝对清单路径查询。
  process.env.JR_HOME = join(home, "visitor");
  assert.deepEqual(await documentation({ files: [book.file, old.file, book.file, own.file] }), [
    mapped, { status: "unknown" }, mapped, { status: "available", entry: local },
  ]);
  process.env.JR_HOME = home;

  await rename(entry, entry + ".original");
  await writeFile(entry, "另一版说明", { flag: "wx" });
  reads.mock.resetCalls();
  assert.partialDeepStrictEqual(await queryDependencies({}, app), [{ alias: "book" }, { alias: "old" }]);
  assert.equal(count(entry), 0);
  await assert.rejects(detail(), /guide\.md.*摘要不符/);
  await assert.rejects(documentation({ files: [book.file] }), /guide\.md.*摘要不符/);
  // 共享范围止于本轮。新的搜索不能继续使用已经移走的锁。
  await rename(file("jr.lock"), file("previous.lock"));
  await assert.rejects(search(query), /book.*未安装/);
});
