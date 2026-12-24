import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { findPackageProject, resolvePackageProject } from "../../src/package-project.ts";
import { projectRef } from "../../src/install-release.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("可选包查询只把已声明但未安装的直接依赖视为缺席", async t => {
  const { file, put } = await projectWorkspace(t);
  const project = await put("provider/jr.yaml", "name: provider\n");
  await put("provider/package.json", { name: "provider", optionalDependencies: { "@fixture/extra": "*" } });
  assert.equal(await findPackageProject(project, "@fixture/extra"), undefined);
  await assert.rejects(resolvePackageProject(project, "@fixture/extra"), /未安装/);
  await assert.rejects(findPackageProject(project, "@fixture/other"), /未声明直接依赖/);
  const link = file("provider/node_modules/@fixture/extra");
  await mkdir(join(file("provider/node_modules"), "@fixture"), { recursive: true });
  await symlink(file("missing"), link, "dir");
  await assert.rejects(findPackageProject(project, "@fixture/extra"), /链接已失效/);
  const other = await put("other/jr.yaml", "name: other\n");
  await put("other/package.json", { dependencies: { "@fixture/extra": "*" } });
  await mkdir(file("other/node_modules"));
  await symlink(file("missing-scope"), file("other/node_modules/@fixture"), "dir");
  await assert.rejects(findPackageProject(other, "@fixture/extra"), /链接已失效/);
});

test("可选包查询核对身份和项目清单，仍返回真实路径与版本", async t => {
  const { file, put } = await projectWorkspace(t);
  const project = await put("provider/jr.yaml", "name: provider\n");
  await put("provider/package.json", { dependencies: { "@fixture/extra": "*" } });
  const root = file("provider/node_modules/@fixture/extra");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "wrong", version: "1.0.0" }));
  await assert.rejects(findPackageProject(project, "@fixture/extra"), /包名.*不符/);
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "@fixture/extra", version: "1.0.0" }));
  await assert.rejects(findPackageProject(project, "@fixture/extra"), /没有 JR 项目清单/);
  await writeFile(join(root, "jr.yaml"), "name: extra\n");
  assert.deepEqual(await findPackageProject(project, "@fixture/extra"), { file: join(root, "jr.yaml"), packageVersion: "1.0.0" });
  assert.deepEqual(await resolvePackageProject(project, "@fixture/extra"), await findPackageProject(project, "@fixture/extra"));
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
      assert.equal(await findPackageProject(provider, name), undefined);
      await assert.rejects(resolvePackageProject(provider, name), /未安装/);
      const nested = modules + "/@fixture/provider/node_modules/" + name;
      await put(nested + "/package.json", { name });
      const own = await put(nested + "/jr.yaml", "name: own-extra");
      assert.equal((await resolvePackageProject(provider, name)).file, own);
    } else {
      assert.equal((await findPackageProject(provider, name))?.file, extra);
      assert.equal((await resolvePackageProject(provider, name)).file, extra);
    }
  }
});

test("仅 package 本地引用接受 optional: true", () => {
  assert.deepEqual(projectRef({ package: "@fixture/extra", optional: true }, "plugins.extra", true),
    { package: "@fixture/extra", optional: true });
  assert.throws(() => projectRef({ package: "@fixture/extra", optional: false }, "plugins.extra", true), /optional/);
  assert.throws(() => projectRef({ package: "@fixture/extra", optional: true }, "plugins.extra", false), /本地/);
  assert.throws(() => projectRef({ package: "@fixture/extra", optional: true, version: "*" }, "plugins.extra", true), /只允许/);
});

test("缺席只延后回调：本地及改挂的普通查询可用，取用与直接执行仍失败", async t => {
  const { file, put } = await projectWorkspace(t);
  const { readProjectDefinition } = await import("../../src/manifest.ts");
  const { listProject, projectExecution } = await import("../../src/project.ts");
  const { executeBatch } = await import("../../src/entrypoints.ts");
  const provider = await put("provider/jr.yaml", `name: provider
plugins:
  extra: {package: '@fixture/extra', optional: true}
  core: {module: ./core.mjs, slots: [/value], callbacks: {/refresh: {}}}
exports:
  actions: {models: ./models.yaml, check: ./check.mjs}
`);
  await put("provider/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("provider/core.mjs", `export default async ({value, refresh}, ctx) => (await ctx.get(value)).refresh ? ctx.call(refresh, {}) : 'local';`);
  await put("provider/check.mjs", `export default () => 'pong';`);
  await put("provider/models.yaml", `run: {$core: {value: {$input: {}}, refresh: {$extra.refresh: {}}}}`);
  const consumer = await put("consumer/jr.yaml", `name: consumer\nplugins: {tool: ../provider/jr.yaml, extra: ./fake.mjs}\n`);
  await put("consumer/fake.mjs", `export default () => { throw new Error('借用了消费方动作'); };`);
  for (const [manifest, prefix] of [[provider, ""], [consumer, "tool."]] as const) {
    const list = await listProject(manifest);
    assert(list.some(entry => entry.name === prefix + "models"));
    const env = projectExecution(await readProjectDefinition(manifest));
    try {
      const { listSettings } = await import("../../plugins/settings/discovery.ts");
      assert.deepEqual(await listSettings(file(prefix ? "consumer" : "provider")), []);
      const request = await env.request({ run: { ["$" + prefix + "models"]: { refresh: false } } });
      const preview = await executeBatch(request, true);
      assert.deepEqual(preview[0].unverifiedCallbacks, [{ action: "extra.refresh", alias: "extra", package: "@fixture/extra" }]);
      assert.deepEqual(await executeBatch(request), [{ id: "default", result: "local" }]);
      const refresh = await env.request({ run: { ["$" + prefix + "models"]: { refresh: true } } });
      await assert.rejects(executeBatch(refresh), /extra.*@fixture\/extra.*未安装/);
      if (!prefix) {
        const direct = await env.request({ run: { "$extra.refresh": {} } });
        await assert.rejects(executeBatch(direct), /extra.*@fixture\/extra.*未安装/);
        const mixed = await env.request({ tasks: [
          { id: "callback", run: { "$core": { value: {}, refresh: { "$extra.refresh": {} } } } },
          { id: "direct", run: { "$extra.refresh": {} } },
        ] });
        await assert.rejects(executeBatch(mixed, true), /extra.*@fixture\/extra.*未安装/);
        await assert.rejects(env.request({ run: { "$core": { value: {}, refresh: { "$extra.refresh": "wrong" } } } }), /空对象/);
      } else {
        await assert.rejects(env.request({ run: { "$tool.extra.refresh": {} } }), /未绑定实例/);
      }
    } finally { await env.close(); }
  }
  const { prepareProject } = await import("../../src/hosted-project.ts");
  const stage = file("stage");
  await mkdir(stage);
  await assert.rejects(prepareProject(stage, {
    owner: consumer, alias: "tool", action: "models", source: "../provider/jr.yaml",
    provider: await readProjectDefinition(provider),
  }, {}), /extra.*@fixture\/extra.*未安装/);
  await put("provider/node_modules/@fixture/extra/package.json", { name: "@fixture/extra", version: "1.0.0" });
  await put("provider/node_modules/@fixture/extra/jr.yaml", `name: extra\nexports: {actions: {refresh: ./refresh.mjs}}\n`);
  await put("provider/node_modules/@fixture/extra/refresh.mjs", `import { appendFile } from 'node:fs/promises';
export default async () => { await appendFile(new URL('./count', import.meta.url), 'x'); return 'refreshed'; };`);
  for (const [manifest, prefix] of [[provider, ""], [consumer, "tool."]] as const) {
    const env = projectExecution(await readProjectDefinition(manifest));
    try {
      const before = await readFile(file("provider/node_modules/@fixture/extra/count"), "utf8").catch(() => "");
      const ordinary = await env.request({ run: { ["$" + prefix + "models"]: { refresh: false } } });
      assert.equal((await executeBatch(ordinary, true))[0].unverifiedCallbacks, undefined);
      assert.deepEqual(await executeBatch(ordinary), [{ id: "default", result: "local" }]);
      assert.equal(await readFile(file("provider/node_modules/@fixture/extra/count"), "utf8").catch(() => ""), before);
      const refresh = await env.request({ run: { ["$" + prefix + "models"]: { refresh: true } } });
      assert.deepEqual(await executeBatch(refresh), [{ id: "default", result: "refreshed" }]);
      assert.equal(await readFile(file("provider/node_modules/@fixture/extra/count"), "utf8"), before + "x");
    } finally { await env.close(); }
  }
  await put("provider/node_modules/@fixture/extra/jr.yaml", `name: extra\nexports: {actions: {other: ./refresh.mjs}}\n`);
  const broken = projectExecution(await readProjectDefinition(provider));
  try {
    await assert.rejects(broken.request({ run: { "$models": { refresh: false } } }), /extra.refresh.*未绑定实例/);
  } finally { await broken.close(); }
});

test("缺少可选回调时仍能发现并改挂命令及其他设置", async t => {
  const { put, file } = await projectWorkspace(t);
  const { listProject, runStructuredCommand } = await import("../../src/project.ts");
  const { listSettings, findSettings } = await import("../../plugins/settings/discovery.ts");
  const { queryEntries } = await import("../../src/discovery.ts");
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
    const advertised = await queryEntries("plugin", {}, manifest);
    assert(Array.isArray(advertised) && advertised.some(item => item.name === name));
    const entries = await listProject(manifest);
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
});

test("未安装别名不借用同名本地动作，必需包仍严格拒绝缺件", async t => {
  const { put } = await projectWorkspace(t);
  const { projectExecution, listProject } = await import("../../src/project.ts");
  const { readProjectDefinition } = await import("../../src/manifest.ts");
  const file = await put("jr.yaml", `plugins:
  extra: {package: '@fixture/extra', optional: true}
  extra.refresh: ./wrong.mjs
`);
  await put("package.json", { dependencies: { "@fixture/extra": "*" } });
  await put("wrong.mjs", `export default () => 'wrong';`);
  const env = projectExecution(await readProjectDefinition(file));
  try {
    await assert.rejects(env.request({ run: { "$extra.refresh": {} } }), /最终名称冲突/);
  } finally { await env.close(); }
  await put("jr.yaml", `plugins: {extra: {package: '@fixture/extra', optional: true}}
exports: {actions: {extra.refresh: ./wrong.mjs}}
`);
  const exported = projectExecution(await readProjectDefinition(file));
  try {
    await assert.rejects(exported.request({ run: { "$extra.refresh": {} } }), /最终名称冲突/);
    await assert.rejects(listProject(file, undefined, "extra.refresh", "action"), /最终名称冲突/);
  } finally { await exported.close(); }
  await put("jr.yaml", `plugins: {extra: {package: '@fixture/extra'}}\n`);
  await assert.rejects(listProject(file), /@fixture\/extra.*未安装/);
});

test("多层公开转导只为点名的缺席回调保留别名与包名，不转导私有依赖", async t => {
  const { put } = await projectWorkspace(t);
  const { readProjectDefinition } = await import("../../src/manifest.ts");
  const { listProject, projectExecution } = await import("../../src/project.ts");
  const { executeBatch } = await import("../../src/entrypoints.ts");
  const leaf = { plugins: { extra: { package: "@fixture/extra", optional: true } } };
  await put("leaf/jr.yaml", leaf);
  await put("leaf/package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("middle/jr.yaml", { plugins: { leaf: "../leaf/jr.yaml" } });
  const top = await put("top/jr.yaml", {
    plugins: { middle: "../middle/jr.yaml", core: { module: "./core.mjs", slots: ["/slot"], callbacks: { "/cb": {} } } },
  });
  await put("top/core.mjs", `export default ({cb, refresh}, ctx) => refresh ? ctx.call(cb, {}) : 'local';`);
  const action = "middle.leaf.extra.refresh";
  const expression = { ["$" + action]: {} };
  const ordinary = { run: { $core: { cb: expression } } };
  assert.deepEqual((await listProject(top)).map(entry => entry.name), ["core"]);
  const absent = projectExecution(await readProjectDefinition(top));
  try {
    const batch = await absent.request(ordinary);
    assert.deepEqual((await executeBatch(batch, true))[0].unverifiedCallbacks, [
      { action, alias: "extra", package: "@fixture/extra" },
    ]);
    assert.deepEqual(await executeBatch(batch), [{ id: "default", result: "local" }]);
    const missing = /extra.*@fixture\/extra.*未安装/;
    await assert.rejects(executeBatch(await absent.request({ run: { $core: { cb: expression, refresh: true } } })), missing);
    await assert.rejects(executeBatch(await absent.request({ run: expression }), true), missing);
    await assert.rejects(executeBatch(await absent.request({ run: { $core: { slot: expression } } })), missing);
  } finally { await absent.close(); }

  await put("leaf/jr.yaml", { ...leaf, exports: {} });
  const hidden = projectExecution(await readProjectDefinition(top));
  try {
    await assert.rejects(hidden.request(ordinary), /middle\.leaf\.extra\.refresh.*未绑定实例/);
  } finally { await hidden.close(); }

  await put("leaf/jr.yaml", leaf);
  await put("leaf/node_modules/@fixture/extra/package.json", { name: "@fixture/extra" });
  await put("leaf/node_modules/@fixture/extra/jr.yaml", { exports: { actions: { refresh: "./refresh.mjs" } } });
  await put("leaf/node_modules/@fixture/extra/refresh.mjs", "export default () => 'fresh';");
  const installed = projectExecution(await readProjectDefinition(top));
  try {
    assert.equal((await executeBatch(await installed.request(ordinary), true))[0].unverifiedCallbacks, undefined);
    assert.deepEqual(await executeBatch(await installed.request({ run: expression })), [{ id: "default", result: "fresh" }]);
  } finally { await installed.close(); }
});

test("作者请求按需加载开发绑定并保留输入，不把开发绑定交给公开组合", async t => {
  const { put } = await projectWorkspace(t);
  const { readProjectDefinition } = await import("../../src/manifest.ts");
  const { projectExecution, runAuthorRequest } = await import("../../src/project.ts");
  const file = await put("jr.yaml", {
    plugins: { extra: { package: "@fixture/extra", optional: true } },
    devPlugins: { core: { module: "./core.mjs", slots: ["/options"], callbacks: { "/refresh": {} } } },
    commands: { build: "./models.yaml" },
    exports: { actions: { models: "./models.yaml" } },
  });
  await put("package.json", { optionalDependencies: { "@fixture/extra": "*" } });
  await put("models.yaml", "run: {$core: {options: {$input: {}}, refresh: {$extra.refresh: {}}}}");
  await put("core.mjs", `export default async ({options, refresh}, ctx) => {
    const input = await ctx.get(options);
    return input.args.includes("--refresh") ? ctx.call(refresh, {}) : input;
  };`);
  const definition = await readProjectDefinition(file);
  assert.deepEqual(await runAuthorRequest(definition, "./models.yaml", ["out"]), { file, args: ["out"] });
  await assert.rejects(runAuthorRequest(definition, "./models.yaml", ["--refresh"]), /extra.*@fixture\/extra.*未安装/);
  await put("through-public.yaml", "run: {$models: {}}");
  await assert.rejects(runAuthorRequest(definition, "./through-public.yaml", []), /\$core.*未绑定实例/);
  const env = projectExecution(definition);
  try {
    await assert.rejects(env.request({ run: { $models: {} } }), /\$core.*未绑定实例/);
  } finally { await env.close(); }
});

test("缺席回调仍核对已知输入、回调占位与权限取用", async () => {
  const { executeBatch } = await import("../../src/entrypoints.ts");
  const { expandRequest } = await import("../../src/request.ts");
  const { preflight } = await import("../../src/bindings.ts");
  const registry = new Map<string, import("../../src/model.ts").Binding>([
    ["core", { version: "1", callbacks: { "/callback": {} }, schema: {
      type: "object", required: ["known"], properties: { known: { type: "string" } },
    }, plugin: { default(input, ctx) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("输入错误");
      ctx.checkPermission(input.callback);
      return "wrong";
    } } }],
    ["extra.refresh", { version: "unavailable", unavailable: { alias: "extra", package: "@fixture/extra" },
      plugin: { default() { throw new Error("不应执行"); } } }],
  ]);
  const input = { callback: { "$extra.refresh": {} }, known: "ok" };
  const request = expandRequest({ run: { "$core": input } }, registry);
  assert.deepEqual((await executeBatch({ registry, request }, true))[0].unverifiedCallbacks,
    [{ action: "extra.refresh", alias: "extra", package: "@fixture/extra" }]);
  await assert.rejects(executeBatch({ registry, request }), /extra.*@fixture\/extra.*未安装/);
  const bad = expandRequest({ run: { "$core": { ...input, known: 1 } } }, registry);
  assert.throws(() => preflight(bad.tasks, registry), /schema/);
});
