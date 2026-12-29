import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { providers } from "../src/accounts.ts";
import { magpieSettings, models } from "../src/defaults.ts";
import native from "../src/native.ts";
import { commands } from "./cli.ts";
import { gateway, workspace } from "./offline.ts";

async function magpiePaths() {
  const settings = magpieSettings();
  return { gateway: await settings.gateway(), cacheDir: await settings.cacheDir() };
}

test("路径设置仅采纳受信层和原环境变量，按字段覆盖默认路径", async t => {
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
  assert.deepEqual(await magpiePaths(), { gateway: userGateway, cacheDir: globalCache });
  process.env.JR_MAGPIE_GATEWAY = join(dir, "environment.json");
  process.env.JR_MAGPIE_CACHE_DIR = join(dir, "environment-cache");
  assert.deepEqual(await magpiePaths(), { gateway: join(dir, "environment.json"), cacheDir: join(dir, "environment-cache") });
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

test("原 status 命令和模型查询沿用全局取值动作，读取路由时才计算缓存目录", async t => {
  const { dir } = await gateway(t, [], () => { throw Error("不应发送"); });
  const root = join(dir, "jr-home");
  const settings = join(root, "settings/@just-run/magpie");
  await mkdir(settings, { recursive: true });
  const log = join(root, "calls");
  await writeFile(log, "");
  await writeFile(join(root, "jr.yaml"), "exports: {actions: {cache: ./cache.mjs, locate: ./cache.mjs#locate}}\n");
  await writeFile(join(root, "cache.mjs"), `
    import { appendFile } from "node:fs/promises";
    export const locate = () => ${JSON.stringify(join(dir, "gateway.json"))};
    export default async () => {
      await appendFile(new URL("./calls", import.meta.url), "cache");
      return ${JSON.stringify(dir)};
    };
  `);
  await writeFile(join(settings, "settings.yaml"), "gateway: {$locate: {}}\ncacheDir: {$cache: {}}\n");
  delete process.env.JR_MAGPIE_CACHE_DIR;
  process.env.JR_MAGPIE_GATEWAY = join(dir, "missing.json");
  await assert.rejects(providers(), /gateway\.json/);
  delete process.env.JR_MAGPIE_GATEWAY;
  const { query } = await commands(join(import.meta.dirname, "../jr.yaml"), "jr-magpie");
  assert.deepEqual(await query("status"), { port: 3425, name: "magpie" });
  assert.equal((await models()).models[0].id, "sample/model");
  assert.equal(await readFile(log, "utf8"), "");
  assert.deepEqual((await providers()).providers, []);
  assert.equal(await readFile(log, "utf8"), "cache");
  assert.ok((await readFile(join(dir, "magpie.json"))).length);
});

test("发送按次复用网关和缓存的 first 请求，each 仍会在发送前重查实例", async t => {
  let switchGateway = false;
  const data = [{ provider: "demo", on: true, pin: "route" }];
  const { dir, posts } = await gateway(t, data, () => Response.json({ ok: true }), {
    async hello() {
      if (switchGateway) await writeFile(join(root, "active"), join(dir, "other.json"));
      return { name: "magpie" };
    },
  });
  const root = join(dir, "jr-home");
  const requests = join(root, "settings/@just-run/magpie/settings.jr");
  await mkdir(requests, { recursive: true });
  await writeFile(join(root, "active"), join(dir, "gateway.json"));
  await writeFile(join(dir, "other.json"), JSON.stringify({ addr: "127.0.0.1:4000", pid: 2, started: "new" }));
  await writeFile(join(root, "jr.yaml"), "exports: {actions: {paths: ./paths.mjs}}\n");
  await writeFile(join(root, "paths.mjs"), `
    import { appendFile, readFile } from "node:fs/promises";
    export default async () => {
      await appendFile(new URL("./calls", import.meta.url), "x");
      const gateway = await readFile(new URL("./active", import.meta.url), "utf8");
      return { gateway, cacheDir: ${JSON.stringify(dir)} };
    }
  `);
  delete process.env.JR_MAGPIE_GATEWAY;
  delete process.env.JR_MAGPIE_CACHE_DIR;
  const configure = (load: "first" | "each") => writeFile(join(requests, "paths.yaml"), JSON.stringify({
    provides: ["gateway", "cacheDir"], load, run: { $paths: {} },
  }));
  const send = () => native({ provider: "demo", path: "v1/infer", headers: {}, body: {} });
  const calls = () => readFile(join(root, "calls"), "utf8");
  await configure("first");
  await send();
  assert.equal(await calls(), "x");
  await send();
  assert.equal(await calls(), "xx");
  await configure("each");
  switchGateway = true;
  await assert.rejects(send(), /发送前.*实例.*变化/);
  assert.equal(posts.length, 2);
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
