import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createSettings } from "@just-run/settings";
import { readAll } from "../../../declarations/manifest.ts";
import { readSettingsDeclaration } from "../../../declarations/settings.ts";
import benchmark from "../examples/benchmark.json" with { type: "json" };
import declaration from "../settings.json" with { type: "json" };
import { systemOneSettings } from "../settings.ts";
import { location, observer } from "../metrics.ts";
import { benchmarks } from "../src/benchmarks.ts";
import { models } from "../src/models.ts";
import decide, { inspectMedia, type Observer } from "../src/action.ts";
import { examples } from "../src/discovery.ts";
import { commands } from "./cli.ts";
import { callbackWorkspace, offline, recorded } from "./offline.ts";

test("清单发现和 Node 调用使用同一份设置声明", async () => {
  const file = join(import.meta.dirname, "../jr.yaml");
  const manifest = await readAll(file);
  assert.ok(manifest.settings);
  assert.deepEqual(readSettingsDeclaration(manifest.settings), declaration);
});

test("受信用户层驱动素材、快照和统计，环境变量覆盖且停记优先", async t => {
  const { dir } = await offline(t);
  for (const name of Object.values(declaration.env)) delete process.env[name];
  const base = join(dir, ".config/jr/settings/@just-run/system-one");
  await mkdir(base, { recursive: true });
  const png = join(dir, "item.png");
  await writeFile(png, Buffer.from("89504e470d0a1a0a", "hex"));
  const params = join(dir, "models.json");
  await writeFile(params, JSON.stringify({ models: { "baseten/bison-1": { gateways: { vercel: { contextTokens: 37 } } } } }));
  const aa = join(import.meta.dirname, "../examples/benchmark.json");
  const db = join(dir, "stats.sqlite");
  const global = join(dir, "jr-home/settings/@just-run/system-one");
  await mkdir(global, { recursive: true });
  await writeFile(join(global, "settings.yaml"), JSON.stringify({ metricsDb: join(dir, "global.sqlite"), metricsDisabled: "0" }));
  await writeFile(join(base, "settings.yaml"), JSON.stringify({ mediaRoot: dir, modelsSnapshot: params, aaSnapshot: aa, metricsDb: db, metricsDisabled: "1" }));
  assert.deepEqual(await location(), { database: db, table: "system_one_requests", enabled: false });
  const benchmarkList = await benchmarks();
  assert.ok(benchmarkList.benchmarks?.length);
  const catalog = await models({ context: 37 });
  assert.ok("models" in catalog && catalog.models.some(row => row.model === "baseten/bison-1"));
  const request = {
    format: "vercel", model: "google/gemini-decision-2",
    input: [{ file: "item.png" }], questions: { arrived: { boolean: "到达？" } },
  };
  assert.equal((await inspectMedia(request)).attachmentBytes, 8);
  process.env.SYSTEM_ONE_METRICS_DISABLED = "0";
  assert.deepEqual(await location(), { database: db, table: "system_one_requests", enabled: true });
  process.env.SYSTEM_ONE_METRICS_DB = "";
  const cwd = process.cwd();
  const settings = createSettings(declaration, { home: dir, jrHome: join(dir, "jr-home"), cwd: dir, env: {} });
  await assert.rejects(settings.set("directory", "mediaRoot", dir), /不允许|来源/);
  const directory = join(dir, ".jr-settings/@just-run/system-one");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "settings.yaml"), JSON.stringify({ mediaRoot: join(dir, "absent") }));
  try {
    process.chdir(dir);
    assert.deepEqual(await location(), { database: null, table: "system_one_requests", enabled: false });
    assert.equal((await inspectMedia(request)).attachmentBytes, 8);
  } finally {
    process.chdir(cwd);
  }
});

test("型号详情分步读取两种快照时复用同一份 .jr 请求，不启动无关的动态通道", async t => {
  const { root, systemOne, writeActions, writeValues } = await callbackWorkspace(t);
  delete process.env.SYSTEM_ONE_METRICS_DISABLED;
  delete process.env.SYSTEM_ONE_MODELS_SNAPSHOT;
  delete process.env.SYSTEM_ONE_AA_SNAPSHOT;
  const requests = join(systemOne, "settings.jr");
  await mkdir(requests);
  await writeValues({ metricsDisabled: "1" });
  await writeFile(join(requests, "via.yaml"), "provides: [via]\nrun: {$missing: {}}\n");
  await writeFile(join(requests, "paths.yaml"), "provides: [modelsSnapshot, aaSnapshot]\nrun: {$paths: {}}\n");
  await writeActions({ paths: "./paths.mjs" });
  const aa = structuredClone(benchmark);
  aa.snapshots[0].models[0].model = "baseten/bison-1";
  await writeFile(join(root, "aa.json"), JSON.stringify(aa));
  await writeFile(join(root, "paths.mjs"), `
    import { appendFile } from "node:fs/promises";
    export default async () => {
      await appendFile(new URL("./calls", import.meta.url), "paths");
      return {
        modelsSnapshot: ${JSON.stringify(join(import.meta.dirname, "../examples/model-snapshot.json"))},
        aaSnapshot: ${JSON.stringify(join(root, "aa.json"))},
      };
    }
  `);
  assert.equal((await location()).enabled, false);
  assert.partialDeepStrictEqual(await models({ model: "baseten/bison-1" }), {
    gateways: { vercel: { contextTokens: 37 } }, aaDecisionIndex: { score: 0, version: "example" },
  });
  assert.equal(await readFile(join(root, "calls"), "utf8"), "paths");
});

test("按阶段取值：无候选不查窗口，窗口不足不查评测或刷新，停记和显式统计跳过数据库", async t => {
  const { dir, root, writeValues, writeActions } = await callbackWorkspace(t);
  for (const name of Object.values(declaration.env)) delete process.env[name];
  const log = join(root, "calls.jsonl");
  const expected: string[] = [];
  async function expectCalls(...added: string[]) {
    expected.push(...added);
    assert.deepEqual(await recorded(log), expected);
  }
  await writeFile(join(root, "choose.mjs"), `
    import { appendFile } from "node:fs/promises";
    export default async ({ field, value }) => {
      await appendFile(new URL("./calls.jsonl", import.meta.url), JSON.stringify(field) + "\\n");
      return value;
    };
  `);
  await writeActions({ choose: "./choose.mjs" });
  const paths = {
    mediaRoot: dir,
    modelsSnapshot: join(import.meta.dirname, "../examples/model-snapshot.json"),
    aaSnapshot: join(import.meta.dirname, "../examples/benchmark.json"),
    refresh: "unused",
    metricsDisabled: "1",
    metricsDb: join(dir, "unused.sqlite"),
  };
  await writeValues(Object.fromEntries(Object.entries(paths).map(([field, value]) => [field, { $choose: { field, value } }])));
  const { query, invoke } = await commands(join(import.meta.dirname, "../jr.yaml"), "system-one");
  const file = join(dir, "request.json");
  const sample = await query("examples", "boolean");
  await writeFile(file, JSON.stringify({ ...sample, input: [{ file: "item.png" }] }));
  await query("schema");
  await query("models", "--format", "vercel");
  assert.deepEqual((await query("models", "--question", "multiChoice", "--native", "--context", "1")).models, []);
  const wrongFormat = await invoke("models", "google/gemini-decision-2", "--format", "openrouter", "--refresh");
  assert.equal(wrongFormat.exitCode, 1);
  assert.match(wrongFormat.stderr, /筛选条件/);
  await query(file);
  await query("check-media", join(import.meta.dirname, "../examples/single.yaml"));
  assert.match((await invoke("run", join(import.meta.dirname, "../examples/single.yaml"))).stderr, /配置 via/);
  await expectCalls();

  const tooSmall = await invoke("models", "baseten/bison-1", "--context", "74", "--refresh");
  assert.equal(tooSmall.exitCode, 1);
  assert.match(tooSmall.stderr, /筛选条件/);
  await expectCalls("modelsSnapshot");
  await query("match", file);
  await expectCalls("modelsSnapshot");

  await writeFile(join(dir, "item.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  assert.equal((await query("check-media", file)).attachmentBytes, 8);
  await expectCalls("mediaRoot");
  assert.partialDeepStrictEqual(await query("models", "--question", "multiChoice", "--context", "1"), {
    models: [{ model: "baseten/bison-1", formats: ["vercel", "openrouter"] }],
  });
  await expectCalls("modelsSnapshot");
  await query("benchmarks");
  await expectCalls("aaSnapshot");

  const custom = t.mock.fn(async () => {});
  const send = async () => ({ answers: { arrived: { type: "boolean", probability: 1 } } });
  const run = (onAttempt?: Observer) => {
    const settings = systemOneSettings();
    return decide(examples.boolean, send, undefined, observer(settings, onAttempt), settings);
  };
  await run();
  await run(custom);
  assert.equal(custom.mock.callCount(), 0);
  await expectCalls("metricsDisabled", "metricsDisabled");
  process.env.SYSTEM_ONE_METRICS_DISABLED = "0";
  await run(custom);
  assert.equal(custom.mock.callCount(), 1);
  await expectCalls();
  assert.deepEqual(await location(), { database: paths.metricsDb, table: "system_one_requests", enabled: true });
  await expectCalls("metricsDb");
});
