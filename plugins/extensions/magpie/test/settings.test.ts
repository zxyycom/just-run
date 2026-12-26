import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createSettings } from "@just-run/settings";
import declaration from "../options.json" with { type: "json" };
import { models, status } from "../src/gateway.ts";
import { magpiePaths } from "../src/settings.ts";
import { gateway, workspace } from "./offline.ts";

test("路径设置仅采纳受信层和原环境变量，Node 与声明使用同一解析", async t => {
  const { dir, home } = await workspace(t);
  const jrHome = join(dir, "jr-home");
  t.mock.method(process, "cwd", () => dir);
  const userDir = join(home, ".config/jr/settings/@just-run/magpie");
  const globalDir = join(jrHome, "settings/@just-run/magpie");
  const directoryDir = join(dir, ".jr-settings/@just-run/magpie");
  delete process.env.JR_MAGPIE_GATEWAY;
  delete process.env.JR_MAGPIE_CACHE_DIR;
  await mkdir(directoryDir, { recursive: true });
  await writeFile(join(directoryDir, "settings.yaml"), JSON.stringify({
    gateway: join(dir, "untrusted.json"),
    cacheDir: join(dir, "untrusted-cache"),
  }));
  assert.deepEqual(await magpiePaths(), {
    gateway: join(home, ".config", "magpie", "gateway.json"), cacheDir: join(home, ".cache", "jr-magpie"),
  });

  for (const path of [userDir, globalDir]) await mkdir(path, { recursive: true });
  const globalCache = join(dir, "global-cache");
  const userGateway = join(dir, "user.json");
  await writeFile(join(globalDir, "settings.yaml"), JSON.stringify({ gateway: join(dir, "global.json"), cacheDir: globalCache }));
  await writeFile(join(userDir, "settings.yaml"), JSON.stringify({ gateway: userGateway }));
  const settings = createSettings(declaration.settings, { cwd: dir, home, jrHome, env: process.env });
  assert.deepEqual(await settings.resolve(), {
    values: { gateway: userGateway, cacheDir: globalCache },
    sources: { gateway: "user", cacheDir: "global" },
  });
  assert.deepEqual(await magpiePaths(), { gateway: userGateway, cacheDir: globalCache });
  process.env.JR_MAGPIE_GATEWAY = join(dir, "environment.json");
  process.env.JR_MAGPIE_CACHE_DIR = join(dir, "environment-cache");
  assert.deepEqual(await magpiePaths(), { gateway: join(dir, "environment.json"), cacheDir: join(dir, "environment-cache") });
  assert.deepEqual((await settings.resolve()).sources, { gateway: "env", cacheDir: "env" });
});

test("环境变量给足路径时跳过全局动作，缺少缓存路径时才按请求取值", async t => {
  const { dir, home } = await workspace(t);
  const requests = join(home, ".config/jr/settings/@just-run/magpie/settings.jr");
  await mkdir(requests, { recursive: true });
  await writeFile(join(requests, "cache.yaml"), "provides: [cacheDir]\nrun: {$paths: {}}\n");
  // 此时全局项目不存在，尝试执行请求就会失败。
  assert.deepEqual(await magpiePaths(), { gateway: join(dir, "gateway.json"), cacheDir: dir });

  const jrHome = join(dir, "jr-home");
  await mkdir(jrHome);
  await writeFile(join(jrHome, "jr.yaml"), "exports: {actions: {paths: ./paths.mjs}}\n");
  const cacheDir = join(dir, "policy-cache");
  await writeFile(join(jrHome, "paths.mjs"), `export default () => (${JSON.stringify({ cacheDir })});`);
  delete process.env.JR_MAGPIE_CACHE_DIR;
  assert.deepEqual(await magpiePaths(), { gateway: join(dir, "gateway.json"), cacheDir });
});

test("查询服务和模型不执行缓存目录的内联动作，读取路由配置时才需要它", async t => {
  const { dir } = await gateway(t, [], () => { throw Error("不应发送"); });
  const root = join(dir, "jr-home");
  const settings = join(root, "settings/@just-run/magpie");
  await mkdir(settings, { recursive: true });
  const log = join(root, "calls");
  await writeFile(log, "");
  await writeFile(join(root, "jr.yaml"), "exports: {actions: {cache: ./cache.mjs}}\n");
  await writeFile(join(root, "cache.mjs"), `
    import { appendFile } from "node:fs/promises";
    export default async () => {
      await appendFile(new URL("./calls", import.meta.url), "cache");
      return ${JSON.stringify(dir)};
    };
  `);
  await writeFile(join(settings, "settings.yaml"), "cacheDir: {$cache: {}}\n");
  delete process.env.JR_MAGPIE_CACHE_DIR;
  assert.equal((await status()).name, "magpie");
  assert.equal((await models()).models[0].id, "sample/model");
  assert.equal(await readFile(log, "utf8"), "");
  assert.equal((await magpiePaths()).cacheDir, dir);
  assert.equal(await readFile(log, "utf8"), "cache");
});

test("路径设置拒绝相对路径与 Windows 非本机绝对路径", async t => {
  const { dir } = await workspace(t);
  const invalidPaths = ["relative/local", ...(process.platform === "win32" ? [
    String.raw`\local`, String.raw`\\synthetic.invalid\share\local`,
  ] : [])];
  for (const [key, valid] of [["JR_MAGPIE_GATEWAY", join(dir, "gateway.json")], ["JR_MAGPIE_CACHE_DIR", dir]]) {
    for (const path of invalidPaths) {
      process.env[key] = path;
      await assert.rejects(magpiePaths(), /本机绝对路径/);
    }
    process.env[key] = valid;
  }
});
