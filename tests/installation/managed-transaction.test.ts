import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtempDisposable, readFile, readdir, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { lockStore, isLockConflict } from "@just-run/paths/lock";
import { readConsistent, readRevision } from "@just-run/paths/isolation";
import { withScopeLocks } from "@just-run/paths/transaction";
import {
  commitTransaction, previewTransaction, recoverTransaction, rollbackPlan, transactionStatus, type Isolation, type SwitchPlan,
} from "../../plugins/launcher/managed/transaction.ts";

const linux = { skip: process.platform !== "linux" };
const text = (file: string) => readFile(file, "utf8");

async function fixture(root: string) {
  const dir = join(root, "deployment");
  const home = join(root, "a");
  const other = join(root, "b");
  const pointer = join(dir, "default.json");
  const manifest = join(home, "jr.yaml");
  const lock = join(home, "jr.lock");
  const link = join(home, "bin", "tool");
  const added = join(other, "jr.yaml");
  await mkdir(dir, { mode: 0o700 });
  await mkdir(join(home, "bin"), { recursive: true, mode: 0o700 });
  await mkdir(other, { mode: 0o700 });
  await writeFile(pointer, JSON.stringify({ revision: "initial", id: "old" }), { mode: 0o600 });
  await writeFile(manifest, "private: old", { mode: 0o600 });
  await writeFile(lock, "lock-1", { mode: 0o644 });
  await writeFile(link, "old-link");
  await chmod(link, 0o751);
  const scope = { homes: [other, home] };
  const plan: SwitchPlan = {
    scope, target: "new", evidence: "reviewed",
    files: [
      { file: manifest, next: { text: "private: new", mode: 0o600 } },
      { file: lock, next: { text: "lock-2", mode: 0o644 } },
      { file: link, next: null },
      { file: added, next: { text: "added", mode: 0o640 } },
    ],
  };
  // 仅此夹具持有临时根；生产接入不得以空回调替代隔离。
  const isolated: Isolation = async (deployment, selected, run) => {
    assert.equal(deployment, dir);
    assert.deepEqual(selected, scope);
    return run();
  };
  const review = async () => plan;
  const { token } = await previewTransaction(dir, plan);
  const apply = () => commitTransaction(dir, scope, token, review, isolated);
  const original = async () => {
    assert.equal(await text(manifest), "private: old");
    assert.equal(await text(lock), "lock-1");
    assert.equal(await text(link), "old-link");
    assert.equal((await lstat(link)).mode & 0o777, 0o751);
    assert(!existsSync(added));
    assert.equal(JSON.parse(await text(pointer)).id, "old");
  };
  const committed = async () => {
    assert.equal(await text(manifest), "private: new");
    assert.equal(await text(lock), "lock-2");
    assert.equal(await text(added), "added");
    assert.equal((await lstat(added)).mode & 0o777, 0o640);
    assert(!existsSync(link));
    const selected = JSON.parse(await text(pointer));
    assert.equal(selected.id, "new");
    assert.equal(selected.previous, "old");
    assert.notEqual(selected.revision, "initial");
    return selected;
  };
  return { dir, home, other, scope, pointer, manifest, lock, link, added, plan, review, token, isolated, apply, original, committed };
}

test("没有隔离、锁冲突、旧授权和同内容替换都在准备前停止", linux, async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-refuse-"));
  const f = await fixture(tmp.path);
  await assert.rejects(commitTransaction(f.dir, f.scope, f.token, f.review), /无法隔离/);
  const held = await lockStore(join(f.other, ".jr-switch-pending"));
  try { await assert.rejects(f.apply, isLockConflict); }
  finally { await held.unlock(); }
  await withScopeLocks({ homes: [f.home] }, async () => {});
  await assert.rejects(commitTransaction(f.dir, f.scope, f.token, async () => ({ ...f.plan, evidence: "changed" }), f.isolated), /重新预检/);
  await writeFile(f.lock + ".other", await text(f.lock), { mode: (await lstat(f.lock)).mode & 0o777 });
  await rename(f.lock + ".other", f.lock);
  await assert.rejects(f.apply, /重新预检/);
  await f.original();
  assert.deepEqual(await readdir(f.dir), ["default.json"]);
  assert.equal(await readRevision(f.home), "");
  await rename(join(f.home, "bin"), join(f.home, "original"));
  await symlink("original", join(f.home, "bin"));
  await assert.rejects(f.apply, /普通目录/);
  await f.original();
});

test("只改绑定仍发布修订；回退只改变原确认范围，指针不重写", linux, async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-binding-"));
  const f = await fixture(tmp.path);
  const before = await lstat(f.pointer, { bigint: true });
  const review = async () => ({ ...f.plan, files: f.plan.files.slice(0, 2), target: undefined });
  const { token } = await previewTransaction(f.dir, await review());
  await commitTransaction(f.dir, f.scope, token, review, f.isolated);
  const id = await readRevision(f.dir);
  assert.ok(id);
  assert.equal(await text(f.lock), "lock-2");
  assert.equal(await text(f.link), "old-link");
  assert(!existsSync(f.added));
  const reverse = () => rollbackPlan(f.dir, id, "confirm reverse");
  const undo = await previewTransaction(f.dir, await reverse());
  assert.deepEqual(undo.writes, [f.manifest, f.lock]);
  await commitTransaction(f.dir, f.scope, undo.token, reverse, f.isolated);
  await f.original();
  assert.equal((await lstat(f.pointer, { bigint: true })).ctimeNs, before.ctimeNs);
  assert.notEqual(await readRevision(f.dir), id);
});

test("离线反向提交恢复权限和缺失项；读中跨越提交、旧确认、后态变化都失败", linux, async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-return-"));
  const f = await fixture(tmp.path);
  const revision = await readRevision(f.home);
  await assert.rejects(readConsistent(f.home, f.apply), /修订变化/);
  const id = await readRevision(f.dir);
  assert.ok(id);
  const selected = await f.committed();
  await assert.rejects(readConsistent(f.home, async () => assert.fail(), revision), /交接/);
  const reverse = () => rollbackPlan(f.dir, id, "new authorization");
  const { token } = await previewTransaction(f.dir, await reverse());
  await commitTransaction(f.dir, f.scope, token, reverse, f.isolated);
  await f.original();
  assert.notEqual(await readRevision(f.dir), id);
  assert.notEqual(await readRevision(f.home), revision);
  const restored = JSON.parse(await text(f.pointer));
  assert.equal(restored.previous, "new");
  assert(!["initial", selected.revision].includes(restored.revision));
  await assert.rejects(f.apply, /重新预检/);
  const last = await readRevision(f.dir);
  await writeFile(f.lock, "user edit");
  await assert.rejects(rollbackPlan(f.dir, last, "again"), /已变化/);
  assert.equal(await text(f.lock), "user edit");
});

// 只在子进程拦截真实系统调用完成点。异常和退出走不同路径，退出后由新入口读盘。
const worker = [
  'import fs from "node:fs/promises";',
  'import { syncBuiltinESMExports } from "node:module";',
  'const [url, dir, json, token, point] = process.argv.slice(1);',
  'const plan = JSON.parse(json);',
  'const [manifest,lock] = plan.files;',
  'const match = {marker:dir+"/.jr-switch-pending",first:manifest.file,second:lock.file,',
  '  pointer:dir+"/default.json",result:"/result",error:lock.file,retry:lock.file,revision:dir+"/.jr-switch-revision"};',
  'let faults = point==="error" ? 1 : point==="retry" ? 2 : 0;',
  'for (const op of ["rename","link","unlink"]) {',
  '  const call = fs[op];',
  '  fs[op] = async (...args) => {',
  '    await call(...args);',
  '    if ((op==="unlink" ? args[0] : args[1]).endsWith(match[point])) {',
  '      if (point==="error" || point==="retry") {',
  '        if (faults-- > 0) { console.error("injected:"+op); throw Error("injected"); }',
  '        return;',
  '      }',
  '      process.exit(73);',
  '    }',
  '  };',
  '}',
  'syncBuiltinESMExports();',
  'const {commitTransaction} = await import(url);',
  'await commitTransaction(dir,plan.scope,token,async()=>plan,async(d,s,run)=>run());',
].join("\n");

function interrupt(f: Awaited<ReturnType<typeof fixture>>, point: string) {
  const url = new URL("../../plugins/launcher/managed/transaction.ts", import.meta.url);
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", worker, url.href, f.dir, JSON.stringify(f.plan), f.token, point],
    { timeout: 10_000, encoding: "utf8", cwd: f.dir, env: { HOME: f.dir, JR_HOME: f.home } });
  if (point === "error" || point === "retry") {
    assert.equal(result.status, 1);
    assert.equal(result.stderr.match(/^injected:link$/gm)?.length, point === "error" ? 1 : 2);
    assert.match(result.stderr, point === "error" ? /已恢复/ : /待核对.*jr.lock/);
  } else assert.equal(result.status, 73, result.stderr);
}

test("标记、声明、指针与完成点中断：已提交只收尾，未提交逆序恢复，重复恢复零写", linux, async () => {
  for (const point of ["marker", "first", "pointer", "revision", "result", "error", "retry"]) {
    await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-resume-"));
    const f = await fixture(tmp.path);
    interrupt(f, point);
    if (point === "error") {
      await f.original();
      assert.equal(await transactionStatus(f.dir), undefined);
      assert.ok(await readRevision(f.dir));
      continue;
    }
    const state = await transactionStatus(f.dir);
    assert.ok(state);
    assert(!JSON.stringify(state).includes("private:"));
    await assert.rejects(readRevision(f.dir), /切换未完成/);
    if (point !== "marker") {
      for (const base of f.scope.homes) await assert.rejects(readRevision(base), /切换未完成/);
    }
    const result = point === "result" ? "committed" : "restored";
    const recover = () => recoverTransaction(f.dir, state.id, f.isolated);
    assert.equal((await recover()).status, result);
    const identity = await lstat(f.manifest, { bigint: true });
    assert.equal((await recover()).status, result);
    assert.equal((await lstat(f.manifest, { bigint: true })).ctimeNs, identity.ctimeNs);
    assert.equal(await readRevision(f.dir), state.id);
    for (const base of f.scope.homes) assert.equal(await readRevision(base), state.id);
    assert.equal(await transactionStatus(f.dir), undefined);
    if (result === "committed") {
      await f.committed();
    } else {
      await f.original();
      if (point === "pointer") assert.notEqual(JSON.parse(await text(f.pointer)).revision, "initial");
    }
    await assert.rejects(f.apply, /重新预检/);
  }
});

test("中断后同内容换文件：保留外来件、备份和标记，其他已恢复项不重写", linux, async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-conflict-"));
  const f = await fixture(tmp.path);
  interrupt(f, "second");
  const state = await transactionStatus(f.dir);
  assert.ok(state);
  await writeFile(f.manifest + ".other", await text(f.manifest), { mode: 0o600 });
  await rename(f.manifest + ".other", f.manifest);
  const ino = (await lstat(f.manifest)).ino;
  const recover = () => recoverTransaction(f.dir, state.id, f.isolated);
  await assert.rejects(recover, /待核对.*jr.yaml/);
  const identity = await lstat(f.lock, { bigint: true });
  await assert.rejects(recover, /待核对.*jr.yaml/);
  assert.equal((await lstat(f.lock, { bigint: true })).ctimeNs, identity.ctimeNs);
  assert.equal(await text(f.lock), "lock-1");
  assert.equal((await lstat(f.manifest)).ino, ino);
  assert.equal(await text(f.manifest), "private: new");
  assert.equal((await transactionStatus(f.dir))?.items[0].state, "conflict");
  await assert.rejects(readRevision(f.home), /切换未完成/);
});

test("已发布的声明被移走，不能把缺失当成本次撤回", linux, async () => {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "jr-missing-"));
  const f = await fixture(tmp.path);
  interrupt(f, "second");
  const state = await transactionStatus(f.dir);
  assert.ok(state);
  await unlink(f.manifest);
  await assert.rejects(recoverTransaction(f.dir, state.id), /无法隔离/);
  await assert.rejects(recoverTransaction(f.dir, state.id, f.isolated), /待核对.*jr.yaml/);
  assert(!existsSync(f.manifest));
  await assert.rejects(readRevision(f.dir), /切换未完成/);
});
