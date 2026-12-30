import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { directory } from "@just-run/sources/cache";
import { findDependencySource, selectDependency } from "@just-run/sources/resolve";
import { manageDependencies } from "../../plugins/install/install.ts";
import { search, show } from "../../plugins/manager/index.ts";
import { projectWorkspace } from "../support/workspace.ts";

const ref = { release: "reader", source: "local", version: "^1.0.0" };

async function fixture(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  const app = await put("jr.yaml", { plugins: { book: ref } });
  const root = "home/sources/local/reader/";
  const code = "export default () => 1;";
  await put(root + "read.mjs", code);
  const publish = (version: string) => put(root + "jr.yaml", {
    name: "reader", version, source: { author: true },
    exports: { actions: { read: "read.mjs" } },
    artifacts: { default: { "read.mjs": { url: "./read.mjs", sha256: hash("sha256", code) } } },
  });
  await publish("1.0.0");
  await manageDependencies("install", {}, app);
  const browse = (version?: string) => selectDependency(app, "book", ref, version, "browse");
  return { app, file, publish, browse };
}

test("浏览仍核对声明、缓存锁、安装清单和目录边界", async t => {
  const { app, file, browse } = await fixture(t);
  const selected = await findDependencySource(app, "book", ref, undefined, "browse");
  assert(selected?.pin);
  assert.equal(selected.pin.sourceName, "local");
  assert.equal(selected.file, (await selectDependency(app, "book", ref)).file);
  const select = (change: Partial<typeof ref>) => selectDependency(app, "book", { ...ref, ...change }, undefined, "browse");
  await assert.rejects(select({ source: "official" }), /来源已变化/);
  await assert.rejects(select({ version: "^2.0.0" }), /锁定版本不满足声明/);

  const dir = dirname(selected.file);
  for (const name of ["jr.lock", "jr.yaml"]) {
    const path = join(dir, name);
    const text = await readFile(path, "utf8");
    // 清单的 source 是作者数据，和锁内的来源身份不同，但都必须原样匹配。
    await writeFile(path, text.replace('"author":true', '"author":false'));
    await assert.rejects(browse(), error => String(error).includes(path + " 缺失或内容不符"));
    await writeFile(path, text);
  }
  const moved = file("moved");
  await rename(dir, moved);
  await symlink(moved, dir, "junction");
  await assert.rejects(browse(), /普通目录/);
});

test("临时浏览只选同源已下载版，不继承给调用，也不在同版冲突时任选缓存", async t => {
  const { app, file, publish, browse } = await fixture(t);
  const version = "2.0.0";
  const state = () => Promise.all([readFile(app), readFile(file("jr.lock"))]);
  const original = await state();
  await publish(version);
  await assert.rejects(browse(version), /未安装/);
  await manageDependencies("install", { target: "book@" + version }, app);
  assert.deepEqual(await state(), original);
  const installed = await selectDependency(app, "book", ref, version);
  await rename(join(dirname(installed.file), "read.mjs"), file("missing.mjs"));
  const selected = await browse(version);
  assert.equal(selected.file, installed.file);
  assert.equal(selected.pin?.version, version);
  const rows = await search({ in: dirname(app), from: "book", version });
  const plugin = rows.find(item => item.kind === "plugin");
  const row = rows.find(item => item.kind === "action");
  assert(plugin && row);
  assert.partialDeepStrictEqual(await show(plugin.show), {
    name: "reader", version, alias: "book", file: installed.file, entries: [{ kind: "action", name: "read" }],
  });
  assert.equal(row.file, installed.file);
  assert.equal(row.projectVersion, version);
  assert.partialDeepStrictEqual(await show(row.show), { name: "book.read", version });
  await assert.rejects(selectDependency(app, "book", ref, version), /read\.mjs.*缺失/);
  assert.equal((await browse()).pin?.version, "1.0.0");
  assert.deepEqual(await state(), original);

  assert(selected.pin);
  const conflicting = { ...selected.pin, description: "同版另一份内容" };
  await mkdir(directory(conflicting));
  await writeFile(join(directory(conflicting), "jr.lock"), JSON.stringify(conflicting));
  await assert.rejects(browse(version), /同版发行内容摘要不符/);
});
