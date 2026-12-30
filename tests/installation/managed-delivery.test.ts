import assert from "node:assert/strict";
import fs, { lstat, mkdtempDisposable, mkdir, readFile, readlink, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { installTree, verifyInstallation } from "../../plugins/delivery/managed.ts";

const identity = { kind: "app" as const, name: "sample", version: "1" };
async function fixture(run: (root: string) => Promise<void>): Promise<void> {
  await using root = await mkdtempDisposable(path.join(os.tmpdir(), "jr-managed-test-"));
  await run(root.path);
}
async function put(root: string, name: string, contents: string): Promise<void> {
  const file = path.join(root, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents);
}

test("首装和升级保留现场与未知文件，移除退役文件并保持包内链接", async () => fixture(async (root) => {
  const first = path.join(root, "first"), second = path.join(root, "second"), target = path.join(root, "app");
  await put(first, "project/pkg/index.js", "old");
  await put(first, "retired", "old");
  await put(first, "replace", "old file");
  await put(first, "old-dir/entry", "old directory");
  await put(first, "settings/site.json", '{"port":1234}');
  await symlink("pkg", path.join(first, "project/link"));
  await installTree(first, target, identity, false);
  const site = path.join(target, "settings/site.json");
  assert.equal(await readFile(site, "utf8"), '{"port":1234}');
  await writeFile(site, '{"port":5678}');
  assert.equal(await readlink(path.join(target, "project/link")), "pkg");
  await put(target, "data/user", "important");
  await put(target, "project/custom", "mine");
  await symlink("data", path.join(target, "local-link"));
  await put(second, "project/pkg/index.js", "new");
  await put(second, "replace/entry", "new directory");
  await put(second, "old-dir", "new file");
  await symlink("pkg", path.join(second, "project/link"));
  await installTree(second, target, { ...identity, version: "2" }, true);
  assert.equal(await readFile(path.join(target, "project/link/index.js"), "utf8"), "new");
  assert.equal(await readFile(site, "utf8"), '{"port":5678}');
  assert.equal(await readFile(path.join(target, "project/custom"), "utf8"), "mine");
  assert.equal(await readlink(path.join(target, "local-link")), "data");
  assert.equal(await readFile(path.join(target, "local-link/user"), "utf8"), "important");
  assert.equal(await readFile(path.join(target, "replace/entry"), "utf8"), "new directory");
  assert.equal(await readFile(path.join(target, "old-dir"), "utf8"), "new file");
  await assert.rejects(readFile(path.join(target, "retired")), { code: "ENOENT" });
}));

test("与新版共享过的用户目录在随版文件退役后仍保留", async () => fixture(async (root) => {
  const first = path.join(root, "first"), second = path.join(root, "second"), target = path.join(root, "app");
  await put(first, "entry", "initial");
  await installTree(first, target, identity, false);
  await mkdir(path.join(target, "custom"));
  await put(second, "custom/managed", "temporary");
  await put(second, "release-only/managed", "temporary");
  await installTree(second, target, { ...identity, version: "2" }, true);
  assert.equal(await readFile(path.join(target, "custom/managed"), "utf8"), "temporary");
  await installTree(first, target, { ...identity, version: "3" }, true);
  assert((await lstat(path.join(target, "custom"))).isDirectory());
  await assert.rejects(lstat(path.join(target, "custom/managed")), { code: "ENOENT" });
  await assert.rejects(lstat(path.join(target, "release-only")), { code: "ENOENT" });
}));

test("用户子文件阻止目录换成文件，用户链接不能成为新版目录", async () => fixture(async (root) => {
  const first = path.join(root, "first"), second = path.join(root, "second"), target = path.join(root, "app");
  await put(first, "shared/entry", "old");
  await put(second, "shared", "new");
  await installTree(first, target, identity, false);
  await put(target, "shared/private", "user");
  await assert.rejects(installTree(second, target, identity, true), /冲突: shared/);
  await rm(path.join(second, "shared"));
  await put(second, "alias/entry", "new");
  await symlink("shared", path.join(target, "alias"));
  await assert.rejects(installTree(second, target, identity, true), /冲突: alias/);
  assert.equal(await readFile(path.join(target, "shared/entry"), "utf8"), "old");
  assert.equal(await readFile(path.join(target, "shared/private"), "utf8"), "user");
  assert.equal(await readlink(path.join(target, "alias")), "shared");
}));

test("身份、受管改动和未知文件冲突均阻止升级，原版保持可用", async () => fixture(async (root) => {
  const first = path.join(root, "first"), second = path.join(root, "second"), target = path.join(root, "app");
  await put(first, "entry", "old");
  await put(second, "entry", "new");
  await installTree(first, target, identity, false);
  await assert.rejects(installTree(second, target, { ...identity, name: "wrong" }, true), /身份/);
  // 也验证文件归属不会把原型上的同名属性当作清单记录。
  await put(second, "toString", "new managed");
  await put(target, "toString", "private");
  await assert.rejects(installTree(second, target, identity, true), /冲突: toString/);
  assert.equal(await readFile(path.join(target, "entry"), "utf8"), "old");
  assert.equal(await readFile(path.join(target, "toString"), "utf8"), "private");
  await rm(path.join(second, "toString"));
  await put(target, "entry", "modified");
  await assert.rejects(installTree(second, target, identity, true), /已改变/);
  assert.equal(await readFile(path.join(target, "entry"), "utf8"), "modified");
}));

test("拒绝非空首装、越界链接、现场内容和损坏清单", async () => fixture(async (root) => {
  const stage = path.join(root, "stage"), target = path.join(root, "app");
  await put(stage, "entry", "ok");
  await put(target, "mine", "keep");
  await assert.rejects(installTree(stage, target, identity, false), /必须为空/);
  assert.equal(await readFile(path.join(target, "mine"), "utf8"), "keep");
  await assert.rejects(lstat(path.join(target, "entry")), { code: "ENOENT" });
  await rm(target, { recursive: true });
  await symlink("../outside", path.join(stage, "escape"));
  await assert.rejects(installTree(stage, target, identity, false), /链接/);
  await rm(path.join(stage, "escape"));
  await put(stage, "settings/extra", "not permitted");
  await assert.rejects(installTree(stage, target, identity, false), /只允许/);
  await rm(path.join(stage, "settings"), { recursive: true });
  await installTree(stage, target, identity, false);
  await put(stage, "entry", "new");
  await put(target, "settings/site.json", '{"port":1234}');
  await put(stage, "settings/site.json", "{}");
  await assert.rejects(installTree(stage, target, identity, true), /现场设置/);
  assert.equal(await readFile(path.join(target, "settings/site.json"), "utf8"), '{"port":1234}');
  await rm(path.join(stage, "settings"), { recursive: true });
  await put(target, "manifest.json", "{bad");
  await assert.rejects(installTree(stage, target, identity, true), /清单/);
  assert.equal(await readFile(path.join(target, "entry"), "utf8"), "ok");
}));

test("已移出旧目录后切换失败，回滚原目录；回滚也失败则禁止接管旧版", async (t) => {
  for (const failRollback of [false, true]) await t.test(failRollback ? "保留恢复材料" : "恢复原路径", async (t) => fixture(async (root) => {
    const first = path.join(root, "first"), second = path.join(root, "second"), target = path.join(await realpath(root), "app");
    await put(first, "entry", "old");
    await put(second, "entry", "new");
    await installTree(first, target, identity, false);
    await put(target, "data/record", "mine");
    const lock = target + ".jr-upgrade", previous = path.join(lock, "previous");
    const rename = fs.rename;
    let reachedSwitch = false;
    const stub = t.mock.method(fs, "rename", async (source: string, dest: string) => {
      if (source === path.join(lock, "next") && dest === target) {
        assert.equal(await readFile(path.join(previous, "entry"), "utf8"), "old");
        await assert.rejects(lstat(target), { code: "ENOENT" });
        reachedSwitch = true;
        throw new Error("injected switch failure");
      }
      if (failRollback && source === previous && dest === target) throw new Error("injected rollback failure");
      await rename(source, dest);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(installTree(second, target, { ...identity, version: "2" }, true), failRollback ? /无法回滚/ : /已恢复原目录/);
    } finally {
      stub.mock.restore();
      syncBuiltinESMExports();
    }
    assert(reachedSwitch);
    if (failRollback) await assert.rejects(installTree(second, target, identity, false), /事务已存在/);
    const restored = failRollback ? previous : target;
    assert.deepEqual(await verifyInstallation(restored), identity);
    assert.equal(await readFile(path.join(restored, "entry"), "utf8"), "old");
    assert.equal(await readFile(path.join(restored, "data/record"), "utf8"), "mine");
    await assert.rejects(lstat(failRollback ? target : lock), { code: "ENOENT" });
  }));
});

test("启动校验返回身份，拒绝受管文件及链接被修改，不要求现场文件固定", async () => fixture(async (root) => {
  const stage = path.join(root, "stage"), target = path.join(root, "app");
  await put(stage, "project/pkg/index.js", "expected");
  await put(stage, "settings/site.json", "{}");
  await symlink("pkg", path.join(stage, "project/link"));
  await installTree(stage, target, identity, false);
  await put(target, "settings/site.json", "changed");
  await put(target, "data/user", "data");
  assert.deepEqual(await verifyInstallation(target), identity);
  await put(target, "project/pkg/index.js", "changed");
  await assert.rejects(verifyInstallation(target), /受管文件已改变/);
  await put(target, "project/pkg/index.js", "expected");
  await rm(path.join(target, "project/link"));
  await symlink("../data", path.join(target, "project/link"));
  await assert.rejects(verifyInstallation(target), /受管链接已改变/);
  await rm(path.join(target, "project/link"));
  await symlink("pkg", path.join(target, "project/link"));
  await rm(path.join(target, "manifest.json"));
  await assert.rejects(verifyInstallation(target), /清单/);
}));
