import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createSettings } from "@just-run/settings";
import declaration from "../options.json" with { type: "json" };
import { magpiePaths } from "../src/settings.ts";
import { offline } from "./offline.ts";

test("路径设置仅采纳受信层和原环境变量，Node 与声明使用同一解析", async t => {
  const { dir } = await offline(t);
  const home = process.env.HOME!;
  const jrHome = process.env.JR_HOME!;
  const userDir = join(home, ".config/jr/settings/@just-run/magpie");
  const globalDir = join(jrHome, "settings/@just-run/magpie");
  const directoryDir = join(dir, ".jr-settings/@just-run/magpie");
  for (const path of [userDir, globalDir, directoryDir]) await mkdir(path, { recursive: true });
  await writeFile(join(globalDir, "settings.yaml"), `gateway: ${dir}/global.json\ncacheDir: ${dir}/global-cache\n`);
  await writeFile(join(userDir, "settings.yaml"), `gateway: ${dir}/user.json\ncacheDir: ${dir}/user-cache\n`);
  await writeFile(join(directoryDir, "settings.yaml"), `gateway: ${dir}/untrusted.json\ncacheDir: ${dir}/untrusted-cache\n`);
  delete process.env.JR_MAGPIE_GATEWAY;
  delete process.env.JR_MAGPIE_CACHE_DIR;
  const settings = createSettings(declaration.settings, { cwd: dir, home, jrHome, env: process.env });
  assert.deepEqual(await settings.resolve(), {
    values: { gateway: join(dir, "user.json"), cacheDir: join(dir, "user-cache") },
    sources: { gateway: "user", cacheDir: "user" },
  });
  assert.deepEqual(await magpiePaths(), { gateway: join(dir, "user.json"), cacheDir: join(dir, "user-cache") });
  process.env.JR_MAGPIE_GATEWAY = join(dir, "environment.json");
  process.env.JR_MAGPIE_CACHE_DIR = join(dir, "environment-cache");
  assert.deepEqual(await magpiePaths(), { gateway: join(dir, "environment.json"), cacheDir: join(dir, "environment-cache") });
  assert.deepEqual((await settings.resolve()).sources, { gateway: "env", cacheDir: "env" });
});
