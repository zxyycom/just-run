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
  const both = await search({ in: app, from: "A" });
  assert.deepEqual(both.map(row => [row.kind, row.name, row.version, row.projectVersion]), [
    ["action", "draw", "brush-v3", "2.0.0"], ["cli", "draw", "2.0.0", "2.0.0"],
  ]);
  assert.deepEqual((await search({ in: app, from: "A", match: { tty: true } })).map(row => row.kind), ["cli"]);
  assert.partialDeepStrictEqual(await show(both[1].show), { kind: "cli", name: "draw" });
});

test("同版双别名只覆盖一个上限；补充保留上游变化，直接给表可以移除整组", async t => {
  const { file, put } = await projectWorkspace(t);
  const provider = (resolution: string) => put("studio/jr.yaml", {
    exports: { actions: { draw } }, capabilities: { actions: { draw: { large: { ...large, resolution }, small } } },
  });
  const studio = await provider("4k");
  const extra = { preview: { resolution: "1k", images: { max: 2 } } };
  const changed = { images: { max: 4 } };
  const app = await put("app/jr.yaml", {
    plugins: { limited: studio, normal: studio },
    capabilities: { from: { limited: { actions: { draw: { large: changed, ...extra } } } } },
  });
  const query = { in: file("app"), match: { images: 5, resolution: "4k" } };
  assert.deepEqual((await search(query)).map(item => item.alias), ["normal"]);
  const selected = { ...query, from: "limited", status: "all" };
  const [limited] = await search(selected);
  assert.deepEqual(limited.sources, [studio + "#/capabilities/actions/draw", app + "#/capabilities/from/limited/actions/draw"]);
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
  const stale = await search({ in: query.in });
  await put("studio/jr.yaml", {
    capabilities: { actions: { draw: { large }, missing: { large }, invalid: { large } } },
    exports: { actions: {
      draw: { module: "./draw.mjs", schema: "./input.json" },
      missing: { ...draw, schema: "./missing.json" }, invalid: { ...draw, schema: "./invalid.yaml#/input" },
    } },
  });
  let inlineReads = 0;
  const inline = { ...draw, get schema() { inlineReads++; return input; } };
  const doc = { exports: { actions: { draw: inline } }, capabilities: { actions: { draw: { large } } } };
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
  assert.deepEqual(all.map(row => [row.alias, row.name]), [["studio", "draw"], ["studio", "paint"]]);
  assert.partialDeepStrictEqual(await show(all[0].show), { name: "studio.draw" });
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
  const [current] = await search({ in: file("app"), from: "service" });
  await assert.rejects(show(current.show), /v4\.yaml/);
  const copy = await put("copy/jr.yaml", studio);
  await put("app/jr.yaml", { ...app, version: "2.0.0", plugins: { service: copy } });
  await assert.rejects(show(dependency.show), /tool.*copy.*重新搜索/);
  await assert.rejects(show(own.show), /local.*2\.0\.0/);
});
