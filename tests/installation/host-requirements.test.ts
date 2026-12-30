import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { mkdir, realpath, rename, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { projectWorkspace } from "../support/workspace.ts";
import { createRequirements } from "../../plugins/pnpm/requirements.ts";
import { withPnpm } from "../../plugins/pnpm/pnpm.ts";

const integrity = "sha512-" + hash("sha512", "original", "base64");
const name = "just-run";
const specifier = "0.2.x";
const declaration = { dependencies: { [name]: specifier } };
const pinned = { dependencies: { [name]: { specifier, version: "0.2.0" } } };
const ordinary = {
  lockfileVersion: "9.0",
  importers: { ".": pinned },
  packages: { "just-run@0.2.0": { resolution: { integrity } } },
  snapshots: { "just-run@0.2.0": {} },
};

test("包外按公开子路径读取，缺声明不查工作区和锁；同一范围缺锁与坏锁分开", async t => {
  const { path, put, file } = await projectWorkspace(t);
  const modules = file("node_modules/@just-run");
  await mkdir(modules, { recursive: true });
  await symlink(join(import.meta.dirname, "../../plugins/pnpm"), join(modules, "pnpm"), "junction");
  const consumer = await put("query.mjs", 'export { createRequirements } from "@just-run/pnpm/requirements";');
  const api: typeof import("../../plugins/pnpm/requirements.ts") = await import(pathToFileURL(consumer).href);
  const manifest = join(await realpath(path), "package.json");
  const lock = file("pnpm-lock.yaml");
  await mkdir(lock);
  const read = api.createRequirements();
  assert.deepEqual(await read(path, name), { kind: "absent", manifest });
  await put("package.json", { version: "0.5.0", peerDependencies: { [name]: "*" }, dependencies: { other: "*" } });
  assert.deepEqual(await read(path, name), { kind: "absent", manifest });
  await put("package.json", declaration);
  await assert.rejects(read(path, name), /pnpm-lock\.yaml.*普通文件/);
  await rename(lock, file("saved"));
  assert.deepEqual(await api.createRequirements()(path, name),
    { kind: "unlocked", manifest, group: "dependencies", specifier });
  await put("pnpm-lock.yaml", { ...ordinary, importers: { other: pinned } });
  await assert.rejects(api.createRequirements()(path, name), /pnpm-lock\.yaml.*importers\[\.\].*成员/);
});

test("同次预览根与成员共用锁，独立核对声明、组和原件；确认重读", async t => {
  const { path, put } = await projectWorkspace(t);
  const manifest = await realpath(await put("package.json", declaration));
  await put("pnpm-workspace.yaml", "packages: ['apps/*']\n");
  const local = "file:../../../bin/jr.tgz";
  const member = await realpath(await put("apps/b/package.json", { devDependencies: { [name]: local } }));
  const archive = "file:../bin/jr.tgz";
  const key = name + "@" + archive;
  const digest = "sha512-" + hash("sha512", "archive", "base64");
  const lock = await realpath(await put("pnpm-lock.yaml", {
    ...ordinary,
    importers: { ".": pinned, "apps/b": { devDependencies: { [name]: { specifier: local, version: archive } } } },
    packages: { ...ordinary.packages, [key]: { version: "0.3.0", resolution: { integrity: digest, tarball: archive } } },
    snapshots: { ...ordinary.snapshots, [key]: {} },
  }));
  const read = createRequirements();
  assert.deepEqual(await read(path, name),
    { kind: "locked", manifest, group: "dependencies", specifier, lock, version: "0.2.0", integrity });
  await put("pnpm-lock.yaml", "invalid: [");
  assert.deepEqual(await read(dirname(member), name), {
    kind: "locked", manifest: member, group: "devDependencies", specifier: local, lock,
    version: "0.3.0", integrity: digest, source: "file:" + join(dirname(lock), "../bin/jr.tgz"),
  });
  await assert.rejects(createRequirements()(dirname(member), name), /pnpm-lock\.yaml.*YAML/);
});

test("有声明才核对锁归属，写入目录配置只拦写入", async t => {
  const { file, put } = await projectWorkspace(t);
  const directory = file("apps/a");
  const manifest = await realpath(await put("apps/a/package.json", declaration));
  await put("pnpm-workspace.yaml", "packages: ['apps/*']\n");
  t.mock.property(process, "env", { ...process.env, PNPM_CONFIG_MODULES_DIR: "elsewhere" });
  assert.deepEqual(await createRequirements()(directory, name), { kind: "unlocked", manifest, group: "dependencies", specifier });
  await assert.rejects(withPnpm({ directory, operation: "install" }, async () => {}), /PNPM_CONFIG.*modulesDir/);
  await put("pnpm-workspace.yaml", "packages: ['apps/*']\nsharedWorkspaceLockfile: false\n");
  await assert.rejects(createRequirements()(directory, name), /pnpm-workspace\.yaml.*sharedWorkspaceLockfile/);
  for (const packages of [["apps/*", "!apps/a"], ["!apps/a", "apps/*"]]) {
    await put("pnpm-workspace.yaml", { packages });
    await assert.rejects(createRequirements()(directory, name), /pnpm-workspace\.yaml.*成员/);
  }
  await put("pnpm-workspace.yaml", "packages: ['apps/*']\n");
  await put("apps/a/pnpm-lock.yaml", ordinary);
  await assert.rejects(createRequirements()(directory, name), /pnpm-lock\.yaml.*冲突/);
});

test("拒绝损坏、重复或无法定版的直接要求", async t => {
  const { path, put } = await projectWorkspace(t);
  for (const [pkg, reason] of [
    ["{", /package\.json/],
    [{ dependencies: [] }, /package\.json.*dependencies/],
    [{ dependencies: { [name]: " " } }, /package\.json.*非空/],
    [{ ...declaration, devDependencies: declaration.dependencies }, /package\.json.*重复/],
    ['{"dependencies":{"just-run":"1.x","just-run":"2.x"}}', /package\.json.*重复/],
    [{ dependencies: { [name]: "file:./original.tgz" } }, /package\.json.*无锁/],
  ] as const) {
    await put("package.json", pkg);
    await assert.rejects(createRequirements()(path, name), reason);
  }
});

test("组、规格、版本、包和原件摘要逐项核对，不从其他条目猜测", async t => {
  const { path, put } = await projectWorkspace(t);
  await put("package.json", declaration);
  const query = () => createRequirements()(path, name);
  await put("pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters: {}\nimporters: {}\n");
  await assert.rejects(query(), /pnpm-lock\.yaml.*重复键/);
  const source = "https://packages.example.org/jr.tgz";
  await put("pnpm-lock.yaml", { ...ordinary, packages: { "just-run@0.2.0": { resolution: { integrity, tarball: source } } } });
  assert.partialDeepStrictEqual(await query(), { kind: "locked", source });
  for (const [patch, error] of [
    [{ lockfileVersion: "6.0" }, /lockfileVersion/],
    [{ importers: { ".": { devDependencies: pinned.dependencies } } }, /依赖组/],
    [{ importers: { ".": { dependencies: { [name]: { specifier: "*", version: "0.2.0" } } } } }, /specifier/],
    [{ importers: { ".": { dependencies: { [name]: { specifier, version: "0.3.0" } } } },
      packages: { "just-run@0.3.0": { resolution: { integrity } } }, snapshots: { "just-run@0.3.0": {} } }, /version/],
    [{ packages: {} }, /packages/],
    [{ snapshots: {} }, /snapshots/],
    [{ packages: { "just-run@0.2.0": { resolution: { integrity: "invalid" } } } }, /integrity/],
    [{ packages: { "just-run@0.2.0": { resolution: { integrity, tarball: "file:elsewhere.tgz" } } } }, /tarball/],
  ] as const) {
    await put("pnpm-lock.yaml", { ...ordinary, ...patch });
    await assert.rejects(query(), reason => {
      assert(reason instanceof Error && reason.message.includes("pnpm-lock.yaml"));
      assert.match(reason.message, error);
      return true;
    });
  }
});

test("file: 不打开目标，须由声明、成员解析和包来源共同证明位置", async t => {
  const { path, put } = await projectWorkspace(t);
  const specifier = "file:./jr.tgz";
  await put("package.json", { dependencies: { [name]: specifier } });
  for (const [version, tarball] of [["file:wrong.tgz", "file:wrong.tgz"], ["file:jr.tgz", "file:wrong.tgz"]]) {
    const key = name + "@" + version;
    await put("pnpm-lock.yaml", {
      lockfileVersion: "9.0",
      importers: { ".": { dependencies: { [name]: { specifier, version } } } },
      packages: { [key]: { version: "0.3.0", resolution: { integrity, tarball } } },
      snapshots: { [key]: {} },
    });
    await assert.rejects(createRequirements()(path, name), /pnpm-lock\.yaml.*tarball/);
  }
});
