import assert from "node:assert/strict";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { OptionalPackageMissing } from "@just-run/contracts/bindings";
import { preflight, preflightWithWarnings } from "../../plugins/schema/preflight.ts";
import { listSettings, findSettings } from "../../plugins/manager/settings-discovery.ts";
import { executeBatch } from "../../plugins/execution/index.ts";
import { queryEntries } from "../../plugins/manager/discovery.ts";
import { prepareHostedAction } from "../../plugins/service/state/hosted-action.ts";
import { dependencyRef } from "../../plugins/sources/references.ts";
import { readAll } from "../../plugins/declarations/manifest.ts";
import type { Binding } from "../../plugins/contracts/model.ts";
import { findPackageManifest, resolvePackageManifest } from "../../plugins/sources/packages.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { loadActions, openActions, runAuthorRequest } from "../../plugins/local/requests.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { selectAction } from "../../plugins/declarations/resolution.ts";
import { expandRequest } from "../../plugins/dsl/request.ts";
import { projectWorkspace } from "../support/workspace.ts";

const missingRefresh = /\$[\w.]*extra\.refresh.*extra.*@fixture\/extra.*未安装/;

test("可选包查询只把已声明但未安装的直接依赖视为缺席", async t => {
  const { file, put } = await projectWorkspace(t);
  const project = await put("provider/jr.yaml", "name: provider\n");
  await put("provider/package.json", { name: "provider", optionalDependencies: { "@fixture/extra": "*" } });
  assert.equal(await findPackageManifest(project, "@fixture/extra"), undefined);
  await assert.rejects(resolvePackageManifest(project, "@fixture/extra"), /未安装/);
  await assert.rejects(findPackageManifest(project, "@fixture/other"), /未声明直接依赖/);
  const link = file("provider/node_modules/@fixture/extra");
  await mkdir(join(file("provider/node_modules"), "@fixture"), { recursive: true });
  await symlink(file("missing"), link, "junction");
  await assert.rejects(findPackageManifest(project, "@fixture/extra"), /链接已失效/);
  const other = await put("other/jr.yaml", "name: other\n");
  await put("other/package.json", { dependencies: { "@fixture/extra": "*" } });
  await mkdir(file("other/node_modules"));
  await symlink(file("missing-scope"), file("other/node_modules/@fixture"), "junction");
  await assert.rejects(findPackageManifest(other, "@fixture/extra"), /链接已失效/);
});

test("已安装的可选包仍要匹配包名并提供项目清单", async t => {
  const { put } = await projectWorkspace(t);
  const project = await put("provider/jr.yaml", "name: provider\n");
  await put("provider/package.json", { dependencies: { "@fixture/extra": "*" } });
  const root = "provider/node_modules/@fixture/extra";
  await put(root + "/package.json", { name: "wrong", version: "1.0.0" });
  await assert.rejects(findPackageManifest(project, "@fixture/extra"), /包名.*不符/);
  await put(root + "/package.json", { name: "@fixture/extra", version: "1.0.0" });
  await assert.rejects(findPackageManifest(project, "@fixture/extra"), /没有 JR 项目清单/);
  const file = await put(root + "/jr.yaml", "name: extra\n");
  assert.deepEqual(await findPackageManifest(project, "@fixture/extra"), { file, packageVersion: "1.0.0" });
});

test("只在提供方的 pnpm 虚拟仓单元内接受同级依赖，不借消费方平铺的同名包", async t => {
  const { put } = await projectWorkspace(t);
  const name = "@fixture/extra";
  const flat = "consumer/node_modules";
  const virtual = flat + "/.pnpm/provider@1.0.0/node_modules";
  for (const modules of [flat, virtual]) {
    const provider = await put(modules + "/@fixture/provider/jr.yaml", "name: provider");
    await put(modules + "/@fixture/provider/package.json", { name: "@fixture/provider", optionalDependencies: { [name]: "*" } });
    await put(modules + "/" + name + "/package.json", { name });
    const extra = await put(modules + "/" + name + "/jr.yaml", "name: extra");
    if (modules === flat) {
      assert.equal(await findPackageManifest(provider, name), undefined);
      const nested = modules + "/@fixture/provider/node_modules/" + name;
      await put(nested + "/package.json", { name });
      const own = await put(nested + "/jr.yaml", "name: own-extra");
      assert.equal((await resolvePackageManifest(provider, name)).file, own);
    } else {
      assert.equal((await findPackageManifest(provider, name))?.file, extra);
    }
  }
});

test("仅 package 本地引用接受 optional: true", () => {
  assert.deepEqual(dependencyRef({ package: "@fixture/extra", optional: true }, "plugins.extra", true),
    { package: "@fixture/extra", optional: true });
  assert.throws(() => dependencyRef({ package: "@fixture/extra", optional: false }, "plugins.extra", true), /optional/);
  assert.throws(() => dependencyRef({ package: "@fixture/extra", optional: true }, "plugins.extra", false), /本地/);
  assert.throws(() => dependencyRef({ package: "@fixture/extra", optional: true, version: "*" }, "plugins.extra", true), /只允许/);
  assert.throws(() => dependencyRef({ module: "./extra.mjs", optional: true }, "plugins.extra", true), /optional.*package/);
});

test("缺席的可选包不阻断已公开的默认动作，不能把私有依赖或拼错的名字设为默认动作", async t => {
  const { put } = await projectWorkspace(t);
  const plugins = { extra: { package: "@fixture/extra", optional: true } };
  const manifest = { defaultAction: "check", plugins, exports: { actions: { check: "./check.mjs" } } };
  const provider = await put("provider/jr.yaml", manifest);
  await put("provider/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("provider/check.mjs", "export default () => 'pong';");
  const consumer = await put("consumer/jr.yaml", { plugins: { lib: "../provider/jr.yaml" } });
  assert.deepEqual((await listEntries(provider)).map(entry => entry.name), ["check"]);
  await assert.rejects(queryEntries({ from: "extra", name: "refresh" }, provider), /extra.*@fixture\/extra.*未安装/);
  const env = openActions(await readAll(consumer));
  try {
    assert.deepEqual(await executeBatch(await env.request({ run: { $lib: {} } })), [{ id: "default", result: "pong" }]);
  } finally { await env.close(); }
  for (const exports of [undefined, {}]) {
    await put("provider/jr.yaml", { defaultAction: "extra.refresh", plugins, exports });
    await assert.rejects(listEntries(provider), /defaultAction.*extra\.refresh.*公开动作/);
  }
  await put("provider/jr.yaml", { ...manifest, defaultAction: "typo" });
  await assert.rejects(listEntries(provider), /defaultAction.*typo.*不是.*公开动作/);
});

test("固定组合在预览中单独标记缺席回调，执行时只延后回调取用", async t => {
  const { file, put } = await projectWorkspace(t);
  const provider = await put("provider/jr.yaml", `name: provider
plugins:
  extra: {package: '@fixture/extra', optional: true}
  core: {module: ./core.mjs, slots: [/value], callbacks: {/refresh: {}}}
exports:
  actions: {models: ./models.yaml, check: ./check.mjs, bad: ./direct.yaml}
`);
  await put("provider/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("provider/core.mjs", `export default async ({value, refresh}, ctx) => (await ctx.get(value)).refresh ? ctx.call(refresh, {}) : 'local';`);
  await put("provider/check.mjs", `export default () => 'pong';`);
  await put("provider/models.yaml", `run: {$core: {value: {$input: {}}, refresh: {$extra.refresh: {}}}}`);
  await put("provider/direct.yaml", { run: { "$extra.refresh": {} } });
  const consumer = await put("consumer/jr.yaml", { plugins: { tool: "../provider/jr.yaml" } });
  const env = openActions(await readAll(provider));
  try {
    const request = await env.request({ tasks: [
      { id: "query", run: { $models: { refresh: false } } },
      { id: "check", run: { $check: {} } },
    ] });
    const preview = await executeBatch(request, true);
    assert.deepEqual(preview.map(task => [task.id, task.unverifiedCallbacks]), [
      ["query", [{ action: "extra.refresh", alias: "extra", package: "@fixture/extra" }]],
      ["check", undefined],
    ]);
    assert.deepEqual(await executeBatch(request), [{ id: "query", result: "local" }, { id: "check", result: "pong" }]);
    const refresh = await env.request({ run: { $models: { refresh: true } } });
    await assert.rejects(executeBatch(refresh), missingRefresh);
    const mixed = await env.request({ tasks: [
      { id: "callback", run: { $core: { value: {}, refresh: { "$extra.refresh": {} } } } },
      { id: "direct", run: { "$extra.refresh": {} } },
    ] });
    await assert.rejects(executeBatch(mixed, true), missingRefresh);
    await assert.rejects(executeBatch(mixed), missingRefresh);
    await assert.rejects(env.request({ run: { $core: { refresh: { $bad: {} } } } }), missingRefresh);
    await assert.rejects(env.request({ run: { $core: { refresh: { "$extra.refresh": "wrong" } } } }), /空对象/);
  } finally { await env.close(); }
  const stage = file("stage");
  await mkdir(stage);
  await assert.rejects(prepareHostedAction(stage, {
    consumer, alias: "tool", action: "models", source: "../provider/jr.yaml",
    provider: await readAll(provider),
  }, {}), /extra.*@fixture\/extra.*未安装/);
  await put("provider/node_modules/@fixture/extra/package.json", { name: "@fixture/extra", version: "1.0.0" });
  await put("provider/node_modules/@fixture/extra/jr.yaml", { exports: { actions: {} } });
  const broken = openActions(await readAll(provider));
  try {
    await assert.rejects(broken.request({ run: { $models: { refresh: false } } }), /extra\.refresh.*未绑定实例/);
  } finally { await broken.close(); }
});

test("缺少可选回调时仍能发现并改挂命令及其他设置", async t => {
  const { put, file } = await projectWorkspace(t);
  const provider = await put("provider/jr.yaml", `name: provider
settings: {id: '@fixture/provider', fields: {}}
plugins:
  extra: {package: '@fixture/extra', optional: true}
  core: {module: ./core.mjs, slots: [/value], callbacks: {/refresh: {}}}
exports:
  cli:
    tool:
      commands:
        check: $check
        models: {call: $models, options: {refresh: boolean}}
  actions: {check: ./check.mjs, models: ./models.yaml}
`);
  await put("provider/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("provider/check.mjs", `export default () => 'pong';`);
  await put("provider/core.mjs", `export default async ({value, refresh}, ctx) => (await ctx.get(value)).refresh ? ctx.call(refresh, {}) : 'local';`);
  await put("provider/models.yaml", `run: {$core: {value: {$input: {}}, refresh: {$extra.refresh: {}}}}`);
  const consumer = await put("consumer/jr.yaml", `name: consumer
plugins: {lib: ../provider/jr.yaml}
exports: {cli: {judge: 'lib#cli/tool'}}
`);
  for (const [manifest, name] of [[provider, "tool"], [consumer, "judge"]] as const) {
    const advertised = await queryEntries({}, manifest);
    assert(Array.isArray(advertised) && advertised.some(item => item.name === name));
    const entries = await listEntries(manifest);
    const command = entries.find(entry => entry.kind === "cli" && entry.name === name);
    assert(command?.kind === "cli" && command.tree);
    const check = await runStructuredCommand(command, ["check"]);
    assert.equal(check.exitCode, 0, check.stderr);
    assert.match(check.stdout, /pong/);
    const models = await runStructuredCommand(command, ["models"]);
    assert.equal(models.exitCode, 0, models.stderr);
    assert.match(models.stdout, /local/);
    const refresh = await runStructuredCommand(command, ["models", "--refresh"]);
    assert.notEqual(refresh.exitCode, 0);
    assert.match(refresh.stderr, /extra.*@fixture\/extra.*未安装/);
    const settings = await listSettings(file(manifest === provider ? "provider" : "consumer"));
    assert(settings.some(item => item.id === "@fixture/provider"));
    assert(!settings.some(item => item.id === "@fixture/extra"));
    assert.deepEqual(await findSettings(name, file(manifest === provider ? "provider" : "consumer")),
      { id: "@fixture/provider", fields: {} });
  }
  await put("consumer/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("consumer/jr.yaml", {
    plugins: { extra: { package: "@fixture/extra", optional: true } },
    exports: { cli: { judge: "extra#cli/tool" } },
  });
  await assert.rejects(listEntries(consumer, undefined, "judge", "cli"), /extra.*@fixture\/extra.*未安装/);
});

test("未安装别名不借用同名本地动作，必需包仍严格拒绝缺件", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("jr.yaml", `plugins:
  extra: {package: '@fixture/extra', optional: true}
  extra.refresh: ./wrong.mjs
`);
  await put("package.json", { dependencies: { "@fixture/extra": "*" } });
  await put("wrong.mjs", `export default () => 'wrong';`);
  const env = openActions(await readAll(file));
  try {
    await assert.rejects(env.request({ run: { "$extra.refresh": {} } }), /最终名称冲突/);
  } finally { await env.close(); }
  await put("jr.yaml", `plugins: {extra: {package: '@fixture/extra', optional: true}}
exports: {actions: {extra.refresh: ./wrong.mjs}}
`);
  const owner = await readAll(file);
  const conflict = /最终名称冲突 extra\.refresh/;
  await assert.rejects(loadActions(owner), conflict);
  await assert.rejects(loadActions(owner, { target: "extra.refresh" }), conflict);
  await assert.rejects(selectAction(owner, "extra.refresh"), conflict);
  const exported = openActions(owner);
  try {
    await assert.rejects(exported.request({ run: { "$extra.refresh": {} } }), conflict);
    await assert.rejects(listEntries(file, undefined, "extra.refresh", "action"), conflict);
  } finally { await exported.close(); }
  await put("jr.yaml", `plugins: {extra: {package: '@fixture/extra'}}\n`);
  const required = openActions(await readAll(file));
  try {
    await assert.rejects(required.request({ run: { "$extra.refresh": {} } }), /@fixture\/extra.*未安装/);
  } finally { await required.close(); }
});

test("私有可选依赖只在声明处延后回调取用，跨层组合保留缺包诊断而不转导绑定", async t => {
  const { put } = await projectWorkspace(t);
  const plugins = {
    extra: { package: "@fixture/extra", optional: true },
    core: { module: "./core.mjs", slots: ["/slot"], callbacks: { "/cb": {} } },
  };
  const leaf = await put("leaf/jr.yaml", { plugins, exports: { actions: { check: "./check.yaml" } } });
  await put("leaf/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("middle/jr.yaml", {
    plugins: { leaf: "../leaf/jr.yaml" }, exports: { actions: { check: "./check.yaml" } },
  });
  await put("middle/check.yaml", "run: {$leaf.check: {}}");
  const top = await put("top/jr.yaml", { plugins: { middle: "../middle/jr.yaml" } });
  await put("leaf/core.mjs", "export default ({cb, refresh}, ctx) => refresh ? ctx.call(cb, {}) : 'local';");
  const action = "extra.refresh";
  const expression = { ["$" + action]: {} };
  const ordinary = { run: { $core: { cb: expression } } };
  await put("leaf/check.yaml", ordinary);
  const wrapped = { run: { "$middle.check": {} } };
  const warning = [{ action, alias: "extra", package: "@fixture/extra" }];
  assert.deepEqual(await listEntries(top), []);
  const absent = openActions(await readAll(leaf));
  try {
    const batch = await absent.request(ordinary);
    assert.deepEqual((await executeBatch(batch, true))[0].unverifiedCallbacks, warning);
    assert.deepEqual(await executeBatch(batch), [{ id: "default", result: "local" }]);
    const missing = /extra.*@fixture\/extra.*未安装/;
    await assert.rejects(executeBatch(await absent.request({ run: { $core: { cb: expression, refresh: true } } })), missing);
    await assert.rejects(executeBatch(await absent.request({ run: expression }), true), missing);
    await assert.rejects(executeBatch(await absent.request({ run: { $core: { slot: expression } } })), missing);
  } finally { await absent.close(); }

  const hidden = openActions(await readAll(top));
  try {
    const batch = await hidden.request(wrapped);
    assert.deepEqual((await executeBatch(batch, true))[0].unverifiedCallbacks, warning);
    assert.deepEqual(await executeBatch(batch), [{ id: "default", result: "local" }]);
    await assert.rejects(hidden.request({ run: { "$middle.leaf.extra.refresh": {} } }), /middle\.leaf\.extra\.refresh.*未绑定实例/);
  } finally { await hidden.close(); }

  await put("leaf/check.yaml", { run: { $core: { cb: expression, refresh: true } } });
  const refresh = openActions(await readAll(top));
  try {
    await assert.rejects(executeBatch(await refresh.request(wrapped)), missingRefresh);
  } finally { await refresh.close(); }
  await put("leaf/node_modules/@fixture/extra/package.json", { name: "@fixture/extra" });
  await put("leaf/node_modules/@fixture/extra/jr.yaml", { exports: { actions: { refresh: "./refresh.mjs" } } });
  await put("leaf/node_modules/@fixture/extra/refresh.mjs", "export default () => 'fresh';");
  const installed = openActions(await readAll(top));
  try {
    const batch = await installed.request(wrapped);
    assert.equal((await executeBatch(batch, true))[0].unverifiedCallbacks, undefined);
    assert.deepEqual(await executeBatch(batch), [{ id: "default", result: "fresh" }]);
    await assert.rejects(installed.request({ run: { "$middle.leaf.extra.refresh": {} } }), /middle\.leaf\.extra\.refresh.*未绑定实例/);
  } finally { await installed.close(); }
});

test("作者命令和公开组合共用开发绑定，按需解析可选回调", async t => {
  const { put } = await projectWorkspace(t);
  const file = await put("jr.yaml", {
    plugins: {
      extra: { package: "@fixture/extra", optional: true, dev: true },
      core: { module: "./core.mjs", dev: true, slots: ["/options"], callbacks: { "/refresh": {} } },
    },
    commands: { build: "./models.yaml" },
    exports: { actions: { models: "./models.yaml" } },
  });
  await put("package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("models.yaml", "run: {$core: {options: {$input: {}}, refresh: {$extra.refresh: {}}}}");
  await put("core.mjs", `export default async ({options, refresh}, ctx) => {
    const input = await ctx.get(options);
    return input.args.includes("--refresh") ? ctx.call(refresh, {}) : input;
  };`);
  const definition = await readAll(file);
  assert.deepEqual(await runAuthorRequest(definition, "./models.yaml", ["out"]), { file, args: ["out"] });
  await assert.rejects(runAuthorRequest(definition, "./models.yaml", ["--refresh"]), /extra.*@fixture\/extra.*未安装/);
  await put("through-public.yaml", "run: {$models: {args: [inner]}}");
  assert.deepEqual(await runAuthorRequest(definition, "./through-public.yaml", []), { args: ["inner"] });
  const env = openActions(definition);
  try {
    assert.deepEqual(await executeBatch(await env.request({ run: { $models: { args: ["direct"] } } })),
      [{ id: "default", result: { args: ["direct"] } }]);
  } finally { await env.close(); }
});

test("缺席回调仍核对已知输入，按动作去重警告，检查回调权限也报告缺包", async () => {
  let checked = false;
  const missing = {
    version: "unavailable", unavailable: { alias: "extra", package: "@fixture/extra" },
    plugin: { default() { throw new Error("不应执行"); } },
  };
  const registry = new Map<string, Binding>([
    ["core", { version: "1", callbacks: { "/callback": {} }, schema: {
      type: "object", required: ["known"], properties: { known: { type: "string" } },
    }, plugin: { default(input, ctx) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("输入错误");
      checked = true;
      ctx.checkPermission(input.callback);
      return "wrong";
    } } }],
    ["extra.refresh", missing],
    ["extra.save", missing],
  ]);
  const input = { callback: { "$extra.refresh": {} }, known: "ok" };
  const request = expandRequest({ run: { "$core": input } }, registry);
  const { tasks } = expandRequest({ tasks: [
    { id: "first", run: { $core: input } },
    { id: "save", run: { $core: { callback: { "$extra.save": {} }, known: "ok" } } },
    { id: "again", run: { $core: input } },
  ] }, registry);
  const warnings = preflightWithWarnings(tasks, registry);
  assert.deepEqual(warnings?.toSorted((a, b) => a.action.localeCompare(b.action)), [
    { action: "extra.refresh", alias: "extra", package: "@fixture/extra" },
    { action: "extra.save", alias: "extra", package: "@fixture/extra" },
  ]);
  assert.throws(() => preflight([{ id: "direct", action: "extra.refresh", input: {}, sources: {} }], registry),
    OptionalPackageMissing);
  await assert.rejects(executeBatch({ registry, request }), missingRefresh);
  assert(checked, "不能把执行前的缺包错误当作回调权限检查失败");
  const bad = expandRequest({ run: { "$core": { ...input, known: 1 } } }, registry);
  await assert.rejects(executeBatch({ registry, request: bad }, true), /known.*schema|schema.*known/);
});
