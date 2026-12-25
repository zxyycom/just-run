import assert from "node:assert/strict";
import { appendFile, link, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { setup } from "../../plugins/just-run/project/setup.ts";
import { projectWorkspace } from "../support/workspace.ts";

const previous = "# 用户原配置\r\nexport GREETING=hello";

async function shell(t: TestContext) {
  const { file, put } = await projectWorkspace(t);
  process.env.JR_HOME = file("tools and docs");
  // 显式 profile 在 Windows 也只修改临时 shell 文件，不触及用户 PATH。
  const profile = await put("profile", previous);
  const read = () => readFile(profile, "utf8");
  return { profile, bin: file("tools and docs/bin"), read, apply: { profile, apply: true }, remove: { profile, remove: true } };
}

test("预览不写入，重复应用不重复添加，撤销恢复没有末尾换行的原文件", async t => {
  const { profile, bin, read, apply, remove } = await shell(t);
  assert.equal((await setup({ profile })).status, "available");
  assert.equal(await read(), previous);
  await assert.rejects(stat(bin), { code: "ENOENT" });
  await setup(apply);
  assert((await stat(bin)).isDirectory());
  const linked = await read();
  assert.match(linked, /tools and docs\/bin'/);
  await setup(apply);
  assert.equal(await read(), linked);
  await setup(remove);
  assert.equal(await read(), previous);
});

test("路径冲突在预览和应用时都报错，且不写入配置或命令目录", async t => {
  const { file, put } = await projectWorkspace(t);
  const contents = "# user\n# Just Run: managed bin\n";
  const profile = await put("profile", contents);
  for (const apply of [false, true]) {
    await assert.rejects(setup({ profile, apply }), /已有不同/);
    assert.equal(await readFile(profile, "utf8"), contents);
    await assert.rejects(stat(file("home/bin")), { code: "ENOENT" });
  }

  const clean = await put("profile", "# user\n");
  const occupied = await put("home/bin", "not a directory");
  for (const apply of [false, true]) {
    await assert.rejects(setup({ profile: clean, apply }), /普通目录/);
    assert.equal(await readFile(clean, "utf8"), "# user\n");
    assert.equal(await readFile(occupied, "utf8"), "not a directory");
  }
});

test("配置文件的父目录不存在时，预览和应用均不创建命令目录", async t => {
  const { file } = await projectWorkspace(t);
  const profile = file("missing/profile");
  for (const apply of [false, true]) {
    await assert.rejects(setup({ profile, apply }), /配置文件.*目录/);
    await assert.rejects(stat(file("home")), { code: "ENOENT" });
    await assert.rejects(stat(file("missing")), { code: "ENOENT" });
  }
  await mkdir(file("missing"));
  assert.equal((await setup({ profile, apply: true })).status, "added");
  assert.match(await readFile(profile, "utf8"), /export PATH=/);
});

test("配置文件不能与命令目录共用同一路径", async t => {
  const { file, put } = await projectWorkspace(t);
  await put("home/other", "");
  const bin = file("home/bin");
  await assert.rejects(setup({ profile: bin, apply: true }), /配置文件与命令目录相同/);
  await assert.rejects(stat(bin), { code: "ENOENT" });
});

test("撤销保留用户后来追加的设置，重复撤销不再修改", async t => {
  const { profile, read, apply, remove } = await shell(t);
  const later = "export THEME=dark\n";
  await setup(apply);
  await appendFile(profile, later);
  await setup(remove);
  assert.equal(await read(), previous + "\n" + later);
  assert.equal((await setup(remove)).status, "unmanaged");
  assert.equal(await read(), previous + "\n" + later);
});

test("不覆盖也不删除用户改过的受管路径", async t => {
  const { profile, read, apply, remove } = await shell(t);
  await setup(apply);
  const edited = (await read()).replace("tools and docs", "my other tools");
  await writeFile(profile, edited);
  for (const input of [apply, remove]) {
    await assert.rejects(setup(input), /已有不同/);
    assert.equal(await read(), edited);
  }
});

test("拒绝经硬链接写入另一份用户配置", async t => {
  const { file, put } = await projectWorkspace(t);
  const shared = await put("shared", previous);
  const alias = file("alias");
  await link(shared, alias);
  await assert.rejects(setup({ profile: alias, apply: true }), /硬链接/);
  assert.equal(await readFile(shared, "utf8"), previous);
});
