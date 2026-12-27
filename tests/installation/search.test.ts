import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";
import { documentation } from "../../plugins/declarations/documentation.ts";
import { run } from "../../plugins/local/index.ts";
import { cliSearch, search, show } from "../../plugins/manager/index.ts";
import { searchEntries } from "../../plugins/manager/search.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

const large = { resolution: "4k", images: { max: 6 } };
const small = { resolution: "2k", images: { max: 14 } };
const draw = { module: "./absent.mjs", version: "brush-v3", description: "绘制插画" };

test("挂载方未变时仍核对命令原声明；旧点查参数继续可用", async t => {
  const { file, put } = await projectWorkspace(t);
  const tool = (name: string, version: string) => ({
    name, version, exports: { cli: { paint: { call: "./paint.mjs" }, color: { call: "./paint.mjs" } } },
  });
  const studio = await put("studio/jr.yaml", tool("studio", "1"));
  const mount = (source: string, name = "paint") => put("app/jr.yaml", {
    name: "app", version: "1", plugins: { tools: source }, exports: { cli: { draw: "tools#cli/" + name } },
  });
  const manifest = await mount(studio);
  const [row] = await search({ in: file("app"), kind: "cli", text: "draw" });
  const detail = await show(row.show);
  assert.partialDeepStrictEqual(detail, { declaration: { provider: "studio", name: "paint", version: "1" } });
  const expected = { file: manifest, provider: "app", projectVersion: "1", version: "1" };
  assert.deepEqual(await show({ ...row.show, expected }), detail);
  // 每次只换原声明身份中的一项，挂载方和公开名始终不变。
  await mount(studio, "color");
  await assert.rejects(show(row.show), /重新搜索/);
  await mount(studio);
  await put("studio/jr.yaml", tool("other", "1"));
  await assert.rejects(show(row.show), /重新搜索/);
  await put("studio/jr.yaml", tool("studio", "2"));
  await assert.rejects(show(row.show), /重新搜索/);
  await mount(await put("copy/jr.yaml", tool("studio", "1")));
  await assert.rejects(show(row.show), /重新搜索/);
});

test("根组缺省时取默认签名的说明和能力，组自身优先，普通子命令不参与", async t => {
  const { file, put } = await projectWorkspace(t);
  const paint = { call: "./paint.mjs", description: "默认画笔", capabilities: { color: "blue" } };
  const commands = { "[file]": paint, save: { ...paint, description: "保存", capabilities: { color: "red" } } };
  const source = await put("studio/jr.yaml", {
    capabilities: { cli: { brush: { legacy: { color: "red" } } } },
    exports: { cli: {
      brush: { commands }, named: { description: "画室", commands }, empty: { capabilities: {}, commands }, ordinary: { save: paint },
    } },
  });
  const query = { in: file("studio"), kind: "cli" };
  assert.deepEqual(await search({ ...query, match: { color: "red" } }), []);
  const rows = await search({ ...query, match: { color: "blue" }, status: "all" });
  assert.deepEqual(rows.map(row => [row.name, row.description, row.status, row.sources]), [
    ["brush", paint.description, "match", [source + "#/exports/cli/brush/commands/[file]/capabilities"]],
    ["named", "画室", "match", [source + "#/exports/cli/named/commands/[file]/capabilities"]],
    ["empty", paint.description, "unknown", [source + "#/exports/cli/empty/capabilities"]],
    ["ordinary", "", "unknown", []],
  ]);
  const matches = await search({ ...query, text: "默认", match: { color: "blue" } });
  assert.deepEqual(matches.map(row => row.name), ["brush"]);
  assert.partialDeepStrictEqual(await show(matches[0].show), { description: paint.description });
});

test("合并表中的能力来源和混写错误指向原始声明", async t => {
  const { file, put } = await projectWorkspace(t);
  const brush = { module: "./paint.mjs", capabilities: { color: "red" } };
  const write = (capabilities: unknown) => put("app/jr.yaml", {
    defs: { brush },
    exports: {
      actions: { $merge: [{ pen: "$/defs/brush" }, { pencil: brush }] },
      cli: { $merge: [{ other: "./other.mjs" }, { "draw <x>": { call: "./paint.mjs", capabilities } }] },
    },
  });
  const source = await write({ color: "blue" });
  for (const kind of [undefined, "action"]) {
    const rows = await search({ in: file("app"), kind, match: { color: "red" } });
    assert.deepEqual(rows.map(row => [row.name, ...row.sources]), [
      ["pen", source + "#/defs/brush/capabilities"],
      ["pencil", source + "#/exports/actions/$merge/1/pencil/capabilities"],
    ]);
  }
  const path = source + "#/exports/cli/$merge/1/draw <x>/capabilities";
  const query = { in: file("app"), text: "draw" };
  const [row] = await search(query);
  assert.deepEqual(row.sources, [path]);
  await write({ groups: { large }, color: "blue" });
  await assert.rejects(search(query), error => String(error).includes(path) && String(error).includes("groups"));
});

test("只含模块的插件可按自身用途发现；三端共用范围、种类和同版点查参数", async t => {
  const { file, put } = await projectWorkspace(t);
  const paths = resolve(import.meta.dirname, "../../plugins/paths/jr.yaml");
  const manage = resolve(import.meta.dirname, "../../plugins/manager/jr.yaml");
  const app = file("app");
  await put("app/jr.yaml", { name: "project", plugins: { paths, manage }, exports: {
    cli: { find: "manage#cli/search" }, actions: { "jr-paths": "./other.mjs" },
  } });
  await put("app/child/empty", "");
  await put("home/jr.yaml", { name: "global", plugins: { paths: "./other.yaml" } });
  await put("home/other.yaml", { name: "jr-paths", version: "global-only" });
  const cli = (launcher: string, ...args: string[]) => JSON.parse(execFileSync(process.execPath, [sourceLauncher, ...args], {
    cwd: file("app/child"), env: { ...process.env, JR_INVOKED_AS: launcher }, encoding: "utf8", timeout: 15_000,
  }));
  const input = { in: app, text: "文件指纹" };
  const rows = await search(input);
  assert.equal(rows.length, 1);
  const [plugin] = rows;
  assert.partialDeepStrictEqual(plugin, { name: "jr-paths", kind: "plugin", alias: "paths", file: paths });
  assert.deepEqual(await show({ in: app, from: "paths" }), []);
  const detail = await show(plugin.show);
  assert.partialDeepStrictEqual(detail, { kind: "plugin", name: "jr-paths", documentation: { status: "available" } });
  assert(detail && typeof detail === "object" && "entries" in detail);
  assert.deepEqual(detail.entries, []);
  assert.deepEqual(cli("jr", "find", input.text), rows);
  // 同名动作也能命中名称；若 CLI 或动作丢掉 kind，结果将多一项。
  const byName = { in: app, text: "jr-paths", kind: "plugin" };
  assert.deepEqual(cli("global-jr", "search", byName.text, "--in", "..", "--kind", byName.kind), rows);
  assert.deepEqual(cli("global-jr", "show", "jr-paths", "--in", "..", "--from", "paths", "--kind", "plugin"), detail);
  assert.deepEqual(cli("global-jr", "search", input.text), []);
  const [global] = await search({ global: true, from: "paths" });
  assert.partialDeepStrictEqual(await show(global.show), { version: "global-only" });
  const target = await put("request.json", { tasks: [
    { id: "find", run: { "$manage.search": byName } },
    { id: "detail", run: { "$manage.show": plugin.show } },
  ] });
  const result = await run({ in: app, target });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ id: "find", result: rows }, { id: "detail", result: detail }]);
  await assert.rejects(search({ in: file("app/child") }), /--in.*jr.yaml/);
  await assert.rejects(search({ ...input, kind: "module" }), /--kind/);
  await assert.rejects(show({ ...plugin.show, path: "read" }), /--path/);
  await put("app/jr.yaml", { plugins: { paths: "../home/other.yaml" } });
  await assert.rejects(show(plugin.show), /重新搜索/);
});

test("按别名只读包内清单；插件模式不展开入口，入口故障不冒充空结果", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("app/jr.yaml", { plugins: { lib: { package: "library" }, broken: "./missing.yaml" } });
  await put("app/package.json", { dependencies: { library: "3.0.0" } });
  await put("app/node_modules/library/package.json", { name: "library", version: "3.0.0" });
  const spec = { name: "reader", version: "1.0.0", description: "本地检索" };
  const source = await put("app/node_modules/library/jr.yaml", spec);
  const query = { in: file("app"), kind: "plugin", from: "lib" };
  const [row] = await search(query);
  assert.partialDeepStrictEqual(await show(row.show), { ...spec, file: source });
  await put("app/node_modules/library/jr.yaml", { ...spec, exports: { cli: { read: "missing#cli/fail" } } });
  assert.deepEqual(await search(query), [row]);
  await assert.rejects(search({ ...query, kind: "cli" }), /missing/);
});

test("插件独有信息不补给入口；旧表只在就地声明缺省时生效，空组和 null 保留原意", async t => {
  const { file, put } = await projectWorkspace(t);
  const legacy = { old: { durationSeconds: { max: 99 } } };
  const studio = await put("studio/jr.yaml", {
    name: "monitor", description: "插件专用词", examples: [{ gpu: false }],
    capabilities: { format: "csv", nullable: null, actions: { systemSeries: legacy, none: legacy, old: legacy } },
    exports: {
      actions: {
        systemSeries: { module: "./a.mjs", capabilities: { durationSeconds: { max: 60 } } },
        none: { module: "./b.mjs", capabilities: {} }, old: "./c.mjs",
      },
      cli: { start: { call: "./start.mjs" } },
    },
  });
  const app = await put("app/jr.yaml", {
    plugins: { machine: studio, other: studio }, capabilities: { from: { machine: { plugin: { default: { format: "json" } } } } },
  });
  const scope = { in: file("app"), from: "machine" };
  assert.deepEqual((await search({ ...scope, text: "专用词" })).map(row => row.kind), ["plugin"]);
  assert.deepEqual(await search({ ...scope, text: "Monitor" }), []);
  const [plugin] = await search({ ...scope, text: "专用词", match: { format: "json", nullable: null } });
  assert.deepEqual(plugin.sources, [studio + "#/capabilities", app + "#/capabilities/from/machine/plugin"]);
  assert.partialDeepStrictEqual(await show(plugin.show), { examples: [{ gpu: false }] });
  assert.deepEqual((await search({ in: scope.in, match: { format: "csv" } })).map(row => row.alias), ["other"]);
  const entries = await search({ ...scope, match: { nullable: null }, status: "unknown" });
  assert.deepEqual(entries.map(row => row.name), ["systemSeries", "none", "old", "start"]);
  for (const row of entries) {
    assert.equal(row.description, "");
    const detail = await show(row.show);
    assert(detail && typeof detail === "object" && !("examples" in detail) && !("example" in detail));
  }
  const query = { ...scope, kind: "action", match: { durationSeconds: 60 } };
  const matched = await search(query);
  assert.deepEqual(matched.map(row => [row.name, row.groups[0].name]), [["systemSeries", "default"], ["old", "old"]]);
  const all = await search({ ...query, status: "all", match: { durationSeconds: 61 } });
  assert.deepEqual(all.map(row => [row.status, row.sources]), [
    ["miss", [studio + "#/exports/actions/systemSeries/capabilities"]],
    ["unknown", [studio + "#/exports/actions/none/capabilities"]],
    ["match", [studio + "#/capabilities/actions/old"]],
  ]);
  const replacement = { plugin: { test: { format: "xml" } } };
  const [direct] = await search({ ...scope, match: { format: "xml" }, capabilities: replacement });
  assert.deepEqual(direct.sources, ["/capabilities/plugin"]);
  assert.deepEqual(await search({ ...query, capabilities: replacement }), []);
});

test("签名和挂载保留原能力位置；显式组与名为 capabilities 的简写子命令互不混淆", async t => {
  const { file, put } = await projectWorkspace(t);
  const studio = await put("studio/jr.yaml", {
    capabilities: { groups: { reserved: { groups: 3, cli: true } }, cli: { paint: { old: { color: false } } } },
    exports: { cli: {
      "paint <src>": { call: "./paint.mjs", capabilities: { color: true } },
      raw: { module: "./raw.mjs", capabilities: { color: true } },
      group: { commands: { capabilities: "./a.mjs" }, capabilities: { color: true } },
      legacy: { capabilities: "./b.mjs" },
    } },
  });
  const app = await put("app/jr.yaml", {
    plugins: { studio }, exports: { cli: { draw: "studio#cli/paint" } },
    capabilities: { from: { studio: { cli: { raw: { default: { color: false } } } } } },
  });
  const input = { in: file("app") };
  const rows = await search({ ...input, kind: "cli", match: { color: true }, status: "all" });
  const paint = studio + "#/exports/cli/paint <src>/capabilities";
  assert.deepEqual(rows.map(row => [row.name, row.status, row.sources]), [
    ["draw", "match", [paint]], ["paint", "match", [paint]],
    ["raw", "miss", [studio + "#/exports/cli/raw/capabilities", app + "#/capabilities/from/studio/cli/raw"]],
    ["group", "match", [studio + "#/exports/cli/group/capabilities"]], ["legacy", "unknown", []],
  ]);
  for (const name of ["group", "legacy"]) {
    assert.partialDeepStrictEqual(await show({ ...input, from: "studio", name, path: "capabilities" }), { path: ["capabilities"] });
  }
  assert.deepEqual((await search({ ...input, match: { groups: 3, cli: true } })).map(row => row.kind), ["plugin"]);
  await put("studio/jr.yaml", { exports: { actions: { draw: { ...draw, capabilities: { groups: { large }, extra: 0 } } } } });
  await assert.rejects(search({ ...input, from: "studio" }), /studio.*#\/exports\/actions\/draw\/capabilities.*groups/);
});

test("Node、请求、CLI 搜索直接依赖，三态和依据与只读匹配动作一致，仍可分别点查", async t => {
  const { file, put } = await projectWorkspace(t);
  const app = file("app");
  const manage = resolve(import.meta.dirname, "../../plugins/manager/jr.yaml");
  const capabilities = resolve(import.meta.dirname, "../../plugins/capabilities/jr.yaml");
  await put("app/jr.yaml", { plugins: { manage, capabilities, A: "../A/jr.yaml", B: "../B/jr.yaml", C: "../C/jr.yaml" } });
  await put("private/jr.yaml", { exports: { actions: { draw } } });
  const studios = { A: { large, small }, B: { large: { ...large, images: { max: 14 } } }, C: undefined };
  for (const [name, groups] of Object.entries(studios)) {
    await put(name + "/jr.yaml", {
      name, version: "2.0.0", plugins: { tool: "../private/jr.yaml", hidden: "./absent.mjs" },
      exports: {
        actions: { draw: { ...draw, examples: [{ name }, { name, images: 1 }] } },
        cli: { draw: { call: "./absent.mjs", description: "绘图命令" } },
      },
      capabilities: { actions: { draw: groups, hidden: { large }, removed: { large } }, cli: { draw: { console: { tty: true } } } },
      ...(name === "C" && { resources: [], documentation: { status: "unknown" } }),
    });
  }
  const entry = await put("A/README.md", "# A");
  const query = { in: app, kind: "action", text: "绘", match: { images: 12, resolution: "4k" } };
  assert.deepEqual((await search(query)).map(row => row.alias), ["B"]);
  assert.deepEqual((await search({ ...query, status: "unknown" })).map(row => row.alias), ["C"]);
  let reads = 0;
  const all = await search({ ...query, status: "all", match: {
    ...query.match, get images() { reads++; return query.match.images; },
  } });
  assert.equal(reads, 1, "多个候选共用一次条件准备");
  assert.deepEqual(all.map(row => [row.alias, row.status]), [["A", "miss"], ["B", "match"], ["C", "unknown"]]);
  const conditions = [{ resolution: "4k" }, { images: 12 }];
  const target = await put("request.json", { tasks: [
    { id: "search", run: { "$manage.search": { ...query, status: "all" } } },
    ...Object.entries(studios).map(([id, groups]) => ({
      id, run: { "$capabilities.match": { groups: groups ?? {}, match: conditions } },
    })),
  ] });
  const response = await run({ in: app, target });
  assert.equal(response.exitCode, 0, response.stderr);
  assert.deepEqual(JSON.parse(response.stdout), [
    { id: "search", result: all },
    ...all.map(({ alias, status, groups }) => ({ id: alias, result: { status, groups } })),
  ]);
  assert.partialDeepStrictEqual(await show({ in: app, from: "manage", name: "search", kind: "action" }), { readOnly: true });
  assert.partialDeepStrictEqual(await show({ in: app, from: "capabilities", name: "match", kind: "action" }), { readOnly: true });
  const invalid = await put("invalid.json", { run: { "$capabilities.match": { groups: { large: null }, match: {} } } });
  const failed = await run({ in: app, target: invalid });
  assert.notEqual(failed.exitCode, 0);
  assert.match(failed.stderr, /\/groups\/large/);
  const cli = execFileSync(process.execPath, [sourceLauncher, "search", "绘", "--in", ".", "--kind", "action",
    "--match", JSON.stringify(conditions), "--status", "all"], {
    cwd: app, env: { ...process.env, JR_INVOKED_AS: "global-jr" }, encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(cli), all);
  for (const row of all) {
    assert.partialDeepStrictEqual(await show(row.show), {
      name: row.alias + ".draw", examples: [{ name: row.alias }, { name: row.alias, images: 1 }],
    });
  }
  assert.deepEqual(await documentation({ files: all.map(row => row.file) }), [
    { status: "available", entry }, { status: "unavailable" }, { status: "unknown" },
  ]);
  const rows = await search({ in: app, from: "A" });
  assert.deepEqual(rows.map(row => [row.kind, row.name, row.version, row.projectVersion]).sort(), [
    ["action", "draw", "brush-v3", "2.0.0"], ["cli", "draw", "2.0.0", "2.0.0"],
    ["plugin", "A", "2.0.0", "2.0.0"],
  ]);
  const terminal = await search({ in: app, from: "A", match: { tty: true } });
  assert.deepEqual(terminal.map(row => row.kind), ["cli"]);
  assert.partialDeepStrictEqual(await show(terminal[0].show), { kind: "cli", name: "draw" });
});

test("同版双别名只覆盖一个上限；补充保留上游变化，直接给表可以移除整组", async t => {
  const { file, put } = await projectWorkspace(t);
  const provider = (resolution: string) => put("studio/jr.yaml", {
    exports: { actions: { draw: { ...draw, capabilities: { groups: { large: { ...large, resolution }, small } } } } },
  });
  const studio = await provider("4k");
  const extra = { preview: { resolution: "1k", images: { max: 2 } } };
  const changed = { images: { max: 4 } };
  const app = await put("app/jr.yaml", {
    plugins: { limited: studio, normal: studio },
    capabilities: { from: { limited: { actions: { draw: { large: changed, ...extra } } } } },
  });
  const query = { in: file("app"), kind: "action", match: { images: 5, resolution: "4k" } };
  assert.deepEqual((await search(query)).map(item => item.alias), ["normal"]);
  assert.deepEqual((await search({ ...query, match: { images: 14, resolution: "2k" } })).map(item => item.alias), ["limited", "normal"]);
  assert.deepEqual(await search({ ...query, match: [{ images: 12 }, { resolution: "4k" }] }), []);
  const selected = { ...query, from: "limited", status: "all" };
  const [limited] = await search(selected);
  assert.deepEqual(limited.sources, [studio + "#/exports/actions/draw/capabilities/groups", app + "#/capabilities/from/limited/actions/draw"]);
  const effective = { actions: { draw: { large: { ...large, ...changed }, small, ...extra } } };
  const [direct] = await search({ ...selected, capabilities: effective });
  assert.deepEqual(direct.groups, limited.groups);
  assert.deepEqual(direct.sources, ["/capabilities/actions/draw"]);
  await provider("8k");
  const updated = { ...selected, match: { resolution: "8k", images: 4 } };
  assert.equal((await search({ ...updated, status: "match" })).length, 1);
  const preview = { ...updated, capabilities: { actions: { draw: extra } } };
  assert.deepEqual(await search({ ...preview, status: "match" }), []);
  const [replaced] = await search(preview);
  assert.equal(replaced.status, "miss");
  assert.deepEqual(replaced.groups.map(group => group.name), ["preview"]);
  const [empty] = await search({ ...updated, capabilities: {} });
  assert.deepEqual([empty.name, empty.status, empty.groups, empty.sources], ["draw", "unknown", [], []]);
  await assert.rejects(search({ ...query, capabilities: effective }), /capabilities.*from/);
  const invalid = { actions: { draw: { large: false } } };
  await assert.rejects(search({ ...selected, capabilities: invalid }), /\/capabilities\/actions\/draw\/large/);
});

test("搜索和旧候选点查不取契约；当前详情读取契约，实际请求仍按上限 4 拒绝 6", async t => {
  const { file, put } = await projectWorkspace(t);
  const input = { type: "object", properties: { images: { type: "integer", maximum: 4 } } };
  const contract = await put("studio/input.json", input);
  const invalid = await put("studio/invalid.yaml", "[");
  const previous = { ...draw, version: "old" };
  const studio = await put("studio/jr.yaml", { exports: { actions: { draw: previous, missing: previous, invalid: previous } } });
  await put("app/jr.yaml", { plugins: { studio } });
  const query = { in: file("app"), match: { images: 6 } };
  const stale = await search({ in: query.in, kind: "action" });
  await put("studio/jr.yaml", {
    capabilities: { actions: { draw: { large }, missing: { large }, invalid: { large } } },
    exports: { actions: {
      draw: { module: "./draw.mjs", schema: "./input.json" },
      missing: { ...draw, schema: "./missing.json" }, invalid: { ...draw, schema: "./invalid.yaml#/input" },
    } },
  });
  let inlineReads = 0;
  const inline = { ...draw, capabilities: large, get schema() { inlineReads++; return input; } };
  const doc = { exports: { actions: { draw: inline } } };
  const local = await searchEntries(query, { doc, file: studio, global: false });
  assert.deepEqual(local.map(item => item.name), ["draw"]);
  assert.equal(inlineReads, 0);

  const sync = t.mock.method(fs, "readFileSync");
  const asyncRead = t.mock.method(files, "readFile");
  syncBuiltinESMExports();
  try {
    const result = await search(query);
    assert.deepEqual(result.map(item => item.name), ["draw", "missing", "invalid"]);
    assert.deepEqual(stale.map(item => item.name), result.map(item => item.name));
    const reads = () => [...sync.mock.calls, ...asyncRead.mock.calls].map(call => call.arguments[0]);
    assert(reads().includes(studio));
    for (const row of stale) await assert.rejects(show(row.show), /old.*(local|brush-v3).*重新搜索/);
    const opened = reads();
    for (const path of [contract, invalid, file("studio/missing.json")]) assert(!opened.includes(path), path);
    assert.partialDeepStrictEqual(await show(result[0].show), { schema: input });
    assert(reads().includes(contract));
  } finally {
    sync.mock.restore();
    asyncRead.mock.restore();
    syncBuiltinESMExports();
  }
  await put("studio/draw.mjs", "export default input => input;");
  const target = await put("call.json", { run: { "$studio.draw": query.match } });
  const reply = await run({ in: query.in, target });
  assert.notEqual(reply.exitCode, 0);
  assert.match(reply.stderr, /images.*schema.*4/);
});

test("全局不重复列出工具；缺席可选包列表跳过、点名报错，坏来源不回退", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("home/package.json", { optionalDependencies: { absent: "1.0.0" } });
  const studio = await put("studio/jr.yaml", { exports: { actions: { draw }, cli: { paint: { call: "./paint.mjs" } } } });
  await put("home/jr.yaml", { plugins: { studio, maybe: { package: "absent", optional: true } } });
  const all = await search({ global: true });
  assert.deepEqual(all.map(row => [row.kind, row.alias, row.name]).sort(), [
    ["action", "studio", "draw"], ["cli", "studio", "paint"], ["plugin", undefined, "home"], ["plugin", "studio", "studio"],
  ]);
  const action = all.find(row => row.kind === "action");
  assert(action);
  assert.partialDeepStrictEqual(await show(action.show), { name: "studio.draw" });
  await assert.rejects(search({ global: true, from: "maybe" }), /可选依赖.*未安装/);
  await put("home/jr.yaml", {
    plugins: { studio }, exports: { cli: { sketch: "studio#cli/paint" } },
    capabilities: { cli: { sketch: { local: { format: "png" } } } },
  });
  const mounted = await search({ global: true, match: { format: "png" } });
  assert.deepEqual(mounted.map(row => row.name), ["sketch"]);
  assert.partialDeepStrictEqual(await show(mounted[0].show), { name: "sketch", declaration: { name: "paint" } });
  await put("app/jr.yaml", { plugins: { studio: "./missing.yaml" }, exports: { actions: { local: draw } } });
  const query = { in: file("app") };
  await assert.rejects(search({ ...query, status: "miss" }), /\/status/);
  await assert.rejects(search({ ...query, match: [null] }), /\/match\/0/);
  await assert.rejects(search(query), /studio.*missing.yaml/);
  await assert.rejects(search({ ...query, from: "missing" }), /找不到项目依赖.*missing/);
  await assert.rejects(search({ ...query, version: "1.0.0" }), /--from/);
  await assert.rejects(search({ global: true, from: "studio", version: "1.0.0" }), /--in/);
  await assert.rejects(search({ ...query, from: "studio", version: "^1" }), /精确版本/);
  const bad = await cliSearch({ match: "{" });
  assert.notEqual(bad.exitCode, 0);
  assert.match(bad.stderr, /--match.*JSON/);
});

test("本层和直接别名分别点查，拒绝清单、提供方、项目版本或动作自有版本漂移", async t => {
  const { file, put } = await projectWorkspace(t);
  const studio = { name: "studio", version: "1.0.0", exports: { actions: { draw } } };
  const tool = await put("tool/jr.yaml", studio);
  const app = { plugins: { service: tool }, exports: studio.exports };
  await put("app/jr.yaml", app);
  const [own, dependency] = await search({ in: file("app"), text: "raw" });
  assert(!("alias" in own));
  assert.partialDeepStrictEqual(await show(own.show), { name: "draw" });
  assert.equal(dependency.alias, "service");
  const next = { $merge: [draw, { version: "brush-v4", schema: "./v4.yaml#/input" }] };
  const changed = { ...studio, exports: { actions: { draw: next } } };
  await put("tool/jr.yaml", { ...changed, version: "2.0.0" });
  await assert.rejects(show(dependency.show), /1\.0\.0.*2\.0\.0/);
  await put("tool/jr.yaml", { ...studio, name: "other" });
  await assert.rejects(show(dependency.show), /studio@1\.0\.0.*other@1\.0\.0/);
  await put("tool/jr.yaml", changed);
  await assert.rejects(show(dependency.show), /brush-v3.*brush-v4.*重新搜索/);
  const [current] = await search({ in: file("app"), from: "service", kind: "action" });
  await assert.rejects(show(current.show), /v4\.yaml/);
  const copy = await put("copy/jr.yaml", studio);
  await put("app/jr.yaml", { ...app, version: "2.0.0", plugins: { service: copy } });
  await assert.rejects(show(dependency.show), /tool.*copy.*重新搜索/);
  await assert.rejects(show(own.show), /local.*2\.0\.0/);
});
