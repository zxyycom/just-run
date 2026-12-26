import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { selectObjectStore } from "../defaults.ts";

test("静态限额优先；动作生成的限额不能与用户层凭据拼成一个目标", async () => {
  await using dir = await mkdtempDisposable(join(tmpdir(), "jr-object-settings-"));
  const home = dir.path;
  const jrHome = join(home, "jr");
  const base = join(home, ".config/jr/settings/@just-run/object-store");
  await mkdir(join(base, "settings.jr"), { recursive: true });
  await mkdir(jrHome);
  await writeFile(join(base, "settings.jr/limit.yaml"), "provides: [maxFiles]\nrun: {$limit: {}}\n");
  await writeFile(join(jrHome, "jr.yaml"), "exports: {actions: {limit: ./limit.mjs, count: ./limit.mjs#count}}\n");
  await writeFile(join(jrHome, "limit.mjs"), `
    import { appendFile } from "node:fs/promises";
    export default async () => {
      await appendFile(new URL("./calls", import.meta.url), "limit");
      return { maxFiles: 5 };
    }
    export async function count() {
      await appendFile(new URL("./calls", import.meta.url), "count");
      return 5;
    }
  `);
  const target = {
    account: "a".repeat(32), bucket: "fixture", prefix: "files", scope: "one",
    index: join(home, "index.sqlite"),
  };
  const data = { ...target, credentials: { from: "demo" } };
  const select = () => selectObjectStore(undefined, { home, cwd: home, jrHome, env: {} });
  const file = join(base, "settings.yaml");
  const calls = () => readFile(join(jrHome, "calls"), "utf8");
  await writeFile(file, JSON.stringify({ ...data, maxFiles: 7 }));
  assert.equal((await select()).target.policy.maxFiles, 7);
  await assert.rejects(calls(), { code: "ENOENT" });
  await writeFile(file, JSON.stringify(data));
  await assert.rejects(select(), /同一受信设置层/);
  assert.equal(await calls(), "limit");
  await writeFile(file, JSON.stringify({ ...data, maxFiles: { $count: {} } }));
  await assert.rejects(select(), /同一受信设置层/);
  assert.equal(await calls(), "limitcount");

  // 缺少必填引用时，限额计算不能启动；凭据字段本身也不能按内联动作解释。
  await writeFile(file, JSON.stringify(target));
  await assert.rejects(select(), /JR Settings/);
  await writeFile(file, JSON.stringify({ ...target, maxFiles: 7, credentials: { $count: {} } }));
  await assert.rejects(select(), /JR Settings/);
  assert.equal(await calls(), "limitcount");
});
