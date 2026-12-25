import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createSettings } from "@just-run/settings";
import { readProjectDefinition } from "../../../project/manifest.ts";
import { readSettingsDeclaration } from "../../../declarations/settings.ts";
import declaration from "../settings.json" with { type: "json" };
import { location, observer } from "../metrics.ts";
import { benchmarks } from "../src/benchmarks.ts";
import { models } from "../src/models.ts";
import { inspectMedia } from "../src/action.ts";
import parseYaml from "../../../dsl/yaml.ts";
import { offline } from "./offline.ts";

test("清单发现和 Node 调用使用同一份设置声明", async () => {
  const file = join(import.meta.dirname, "../jr.yaml");
  assert.partialDeepStrictEqual(parseYaml(await readFile(file, "utf8")), { settings: "./settings.json#" });
  const project = await readProjectDefinition(file);
  assert.ok(project.settings);
  assert.deepEqual(readSettingsDeclaration(project.settings), declaration);
});

test("受信用户层驱动素材、快照和统计，环境变量覆盖且停记优先", async t => {
  const { dir } = await offline(t);
  for (const name of ["SYSTEM_ONE_MEDIA_ROOT", "SYSTEM_ONE_MODELS_SNAPSHOT", "SYSTEM_ONE_AA_SNAPSHOT", "SYSTEM_ONE_METRICS_DB", "SYSTEM_ONE_METRICS_DISABLED"]) delete process.env[name];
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
  assert.deepEqual(location(), { database: db, table: "system_one_requests", enabled: false });
  assert.equal(observer(async () => {}), undefined);
  const benchmarkList = benchmarks();
  assert.ok(benchmarkList.benchmarks?.length);
  const catalog = models({ context: 37 });
  assert.ok("models" in catalog && catalog.models.some(row => row.model === "baseten/bison-1"));
  const request = {
    format: "vercel", model: "google/gemini-decision-2",
    input: [{ file: "item.png" }], questions: { arrived: { boolean: "到达？" } },
  };
  assert.equal((await inspectMedia(request)).attachmentBytes, 8);
  process.env.SYSTEM_ONE_METRICS_DISABLED = "0";
  assert.deepEqual(location(), { database: db, table: "system_one_requests", enabled: true });
  assert.equal(typeof observer(async () => {}), "function");
  process.env.SYSTEM_ONE_METRICS_DB = "";
  const cwd = process.cwd();
  const settings = createSettings(declaration, { home: dir, jrHome: join(dir, "jr-home"), cwd: dir, env: {} });
  await assert.rejects(settings.set("directory", "mediaRoot", dir), /不允许|来源/);
  const directory = join(dir, ".jr-settings/@just-run/system-one");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "settings.yaml"), JSON.stringify({ mediaRoot: join(dir, "absent") }));
  try {
    process.chdir(dir);
    assert.deepEqual(location(), { database: null, table: "system_one_requests", enabled: false });
    assert.equal((await inspectMedia(request)).attachmentBytes, 8);
  } finally {
    process.chdir(cwd);
  }
});

test("静态设置只取所需字段，不启动无关的动态默认通道", async t => {
  const { dir } = await offline(t);
  delete process.env.SYSTEM_ONE_METRICS_DISABLED;
  const base = join(dir, ".config/jr/settings/@just-run/system-one");
  await mkdir(join(base, "settings.jr"), { recursive: true });
  await writeFile(join(base, "settings.yaml"), JSON.stringify({ metricsDisabled: "1" }));
  await writeFile(join(base, "settings.jr/via.yaml"), JSON.stringify({ provides: ["via"], run: { "$missing": {} } }));
  assert.equal(location().enabled, false);
  assert.partialDeepStrictEqual(models({ model: "google/gemini-decision-2" }), {
    model: "google/gemini-decision-2",
  });
});

test("停记和显式统计目标都不依赖本机数据库路径", async t => {
  const { dir } = await offline(t);
  delete process.env.SYSTEM_ONE_METRICS_DB;
  const base = join(dir, ".config/jr/settings/@just-run/system-one/settings.jr");
  await mkdir(base, { recursive: true });
  await writeFile(join(base, "database.yaml"), JSON.stringify({ provides: ["metricsDb"], run: { "$missing": {} } }));
  const custom = async () => {};
  assert.throws(() => observer(), /异步/);
  assert.equal(typeof observer(custom), "function");
  process.env.SYSTEM_ONE_METRICS_DISABLED = "1";
  assert.equal(observer(), undefined);
  assert.equal(observer(custom), undefined);
});
