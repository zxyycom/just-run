import assert from "node:assert/strict";
import { hash } from "node:crypto";
import fs, { chmod, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { entryScript } from "../../plugins/launcher/managed/entry.ts";
import { plan } from "../../plugins/launcher/managed/plan.ts";
import { readState, withDeploymentLock } from "../../plugins/launcher/managed/store.ts";
import { consumerManifest, hostId, installation, staticDigest, workspace } from "../../plugins/launcher/managed/verify.ts";
import { projectWorkspace } from "../support/workspace.ts";

async function deployment(t: TestContext) {
  const { file, home, put } = await projectWorkspace(t);
  const dir = file("managed");
  for (const name of ["jr", "global-jr", "jr-admin"] as const) {
    await chmod(await put("managed/bin/" + name, entryScript(name)), 0o755);
  }
  const scope = { projects: [] as string[], homes: [home] };
  const pointer = join(dir, "default.json");
  const catalog = join(dir, "catalog.json");
  async function add(id: string, initial = false) {
    const input = { ...scope, action: "add" as const, id, initial };
    const { token } = await plan(dir, input);
    assert.equal((await plan(dir, { ...input, confirm: token })).applied, true);
  }
  return { dir, file, home, put, scope, pointer, catalog, add };
}

// 本组只消费已准备好的静态证据。包管理、自检与真正的压缩包留给 prepare 专项。
async function host({ put, file }: Awaited<ReturnType<typeof deployment>>, version: string, source = "local") {
  const archive = source + version;
  const integrity = "sha512-" + hash("sha512", archive, "base64");
  const pkg = JSON.stringify({
    name: "just-run", version, type: "module", engines: { node: ">=24" },
    bin: { jr: "bin/jr.js", "global-jr": "bin/global-jr.js" },
  });
  const manifest = JSON.stringify({ name: "just-run", version });
  const bin = "throw Error('预检不执行宿主');";
  const digest = staticDigest(Buffer.from(pkg), Buffer.from(manifest), Buffer.from(bin), Buffer.from(bin));
  const frozen = "lockfileVersion: '9.0'\n";
  const id = hostId({ source, version, integrity, digest, lock: hash("sha256", frozen) });
  const base = "managed/hosts/" + id;
  await put(base + "/host.tgz", archive);
  await put(base + "/package.json", consumerManifest);
  await put(base + "/pnpm-workspace.yaml", workspace);
  await put(base + "/pnpm-lock.yaml", frozen);
  const root = base + "/node_modules/just-run";
  await put(root + "/package.json", pkg);
  await put(root + "/jr.yaml", manifest);
  await put(root + "/bin/jr.js", bin);
  await put(root + "/bin/global-jr.js", bin);
  const result = await installation(await fs.realpath(file(base)), source, integrity);
  await put(base + "/host.json", result);
  return result;
}

test("首次默认需明示；预览、空 Home 和确认无差异均不取锁、不创建目录", async t => {
  const lab = await deployment(t);
  const { dir, scope, file, pointer, catalog } = lab;
  const a = await host(lab, "0.4.0");
  const input = { ...scope, id: a.id, action: "add" as const };
  await assert.rejects(plan(dir, input), /initial/);
  const files = await readdir(file(""), { recursive: true });
  await assert.rejects(plan(file("missing/deploy"), { ...input, initial: true, confirm: "invalid" }), /ENOENT/);
  const initial = { ...input, initial: true };
  const global = join(dir, "bin/global-jr");
  await writeFile(global, "");
  await assert.rejects(plan(dir, initial), /global-jr.*入口/);
  await writeFile(global, entryScript("global-jr"));
  const preview = await withDeploymentLock(dir, () => plan(dir, initial));
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.writes, [pointer, catalog]);
  await assert.rejects(plan(dir, { ...initial, confirm: "" }), /确认/);
  assert.deepEqual(await readdir(file(""), { recursive: true }), files);
  assert.equal((await plan(dir, { ...initial, confirm: preview.token })).applied, true);
  const original = await readState(dir);
  await withDeploymentLock(dir, async () => {
    for (const action of ["add", "switch"] as const) {
      const noop = await plan(dir, { ...input, action });
      assert.deepEqual(noop.writes, []);
      assert.equal((await plan(dir, { ...input, action, confirm: noop.token })).applied, false);
    }
  });
  assert.deepEqual(await readState(dir), original);
  await assert.rejects(plan(dir, { action: "rollback", ...scope }), /前值/);
});

test("首装只留下默认引用时，须重新预览同一目标 add --initial，仅补发集合", async t => {
  const lab = await deployment(t);
  const { dir, scope, pointer, catalog } = lab;
  const target = await host(lab, "0.4.0");
  const other = await host(lab, "0.3.0");
  const input = { ...scope, action: "add" as const, id: target.id, initial: true };
  const old = await plan(dir, input);
  const bytes = JSON.stringify({ id: target.id, revision: "interrupted" }, null, 2);
  await writeFile(pointer, bytes);
  await assert.rejects(plan(dir, { ...input, confirm: old.token }), /确认/);
  await assert.rejects(plan(dir, { ...input, initial: false }), /default\.json.*默认引用/);
  await assert.rejects(plan(dir, { ...input, id: other.id }), /目标不符/);
  const preview = await plan(dir, input);
  assert.deepEqual(preview.writes, [catalog]);
  await assert.rejects(readFile(catalog), { code: "ENOENT" });
  assert.equal((await plan(dir, { ...input, confirm: preview.token })).applied, true);
  assert.deepEqual((await readState(dir)).catalog.hosts, [target]);
  assert.equal(await readFile(pointer, "utf8"), bytes);
});

test("加入改变无锁最高版，换默认只替换指针，回退保留集合并使旧确认失效", async t => {
  const lab = await deployment(t);
  const { dir, file, put, add, catalog, pointer } = lab;
  const a = await host(lab, "0.4.0");
  const b = await host(lab, "0.2.7");
  const c = await host(lab, "0.2.8");
  await add(a.id, true);
  await add(b.id);
  const before = await readFile(pointer);
  await put("range/jr.yaml", {});
  await put("range/package.json", { dependencies: { "just-run": "0.2.x" } });
  await put("app/jr.yaml", { plugins: { left: "../feed/jr.yaml" } });
  await put("app/jr.lock", { plugins: { left: {
    name: "tool", version: "1.0.0", runtime: a.version, source: "../feed/jr.yaml", platform: "default",
    artifacts: { "echo.mjs": { url: "./echo.mjs", sha256: "a".repeat(64) } },
    exports: { actions: { echo: "echo.mjs" } }, plugins: {},
  } } });
  const scope = { projects: [file("range"), file("app")], homes: [lab.home, file("missing/home")] };
  const change = { ...scope, action: "switch" as const, id: b.id };
  const old = await plan(dir, change);
  const joinC = { ...scope, action: "add" as const, id: c.id };
  const preview = await plan(dir, joinC);
  assert.partialDeepStrictEqual(preview.projects, [
    { status: "changed", before: { host: { id: b.id } }, after: { host: { id: c.id } } },
    { status: "unchanged", after: { host: { id: a.id } } },
  ]);
  assert.deepEqual(preview.writes, [catalog]);
  assert.equal((await readState(dir)).catalog.hosts.length, 2);
  await plan(dir, { ...joinC, confirm: preview.token });
  assert.deepEqual(await readFile(pointer), before);
  await assert.rejects(plan(dir, { ...change, confirm: old.token }), /确认/);
  const full = await readFile(catalog);

  // 只有 range 选中 c。即便入口原文和安装摘要相同，替换文件后也须重新预览。
  const reviewed = await plan(dir, change);
  assert.partialDeepStrictEqual(reviewed.projects[0], { before: { host: { id: c.id } }, after: { host: { id: c.id } } });
  await rename(await put("replacement.js", await readFile(c.bins.jr, "utf8")), c.bins.jr);
  await assert.rejects(plan(dir, { ...change, confirm: reviewed.token }), /确认/);
  assert.deepEqual(await readFile(pointer), before);

  const swap = await plan(dir, change);
  assert.deepEqual(swap.writes, [pointer]);
  assert.partialDeepStrictEqual(swap.projects, [
    { status: "unchanged", after: { host: { id: c.id } } },
    { status: "changed", providers: { providers: [{ alias: "left", runtime: { before: "match", after: "conflict" } }] } },
  ]);
  assert.equal(swap.homes.length, scope.homes.length);
  for (const home of swap.homes) {
    assert.equal(home.service.online, "unknown");
    assert.equal(home.after.entry, b.bins["global-jr"]);
  }
  const confirmed = { ...change, confirm: swap.token };
  await withDeploymentLock(dir, () => assert.rejects(plan(dir, confirmed), /独占锁/));
  assert.deepEqual(await readFile(pointer), before);
  await plan(dir, confirmed);
  const switched = (await readState(dir)).pointer;
  assert.partialDeepStrictEqual(switched, { id: b.id, previous: a.id });
  assert.deepEqual(await readFile(catalog), full);
  const undo = { ...scope, action: "rollback" as const };
  const rollback = await plan(dir, undo);
  assert.partialDeepStrictEqual(rollback.projects[0], { status: "unchanged", after: { host: { id: c.id } } });
  await plan(dir, { ...undo, confirm: rollback.token });
  const restored = (await readState(dir)).pointer;
  assert.partialDeepStrictEqual(restored, { id: a.id, previous: b.id });
  assert.equal(new Set([restored.revision, switched.revision, swap.pointer?.revision]).size, 3);
  assert.deepEqual(await readFile(catalog), full);
  await assert.rejects(plan(dir, confirmed), /确认/);
});

test("同版异源有歧义；提交前重验候选、项目和共享锁", async t => {
  const lab = await deployment(t);
  const { dir, put, file, add, catalog, scope } = lab;
  const a = await host(lab, "0.2.7");
  const b = await host(lab, "0.2.7", "other");
  await add(a.id, true);
  const original = await readFile(catalog);
  const key = "just-run@" + a.version;
  const dependency = { specifier: "0.2.x", version: a.version };
  const importer = { dependencies: { "just-run": dependency } };
  await put("ws/pnpm-workspace.yaml", "packages: ['*']");
  const lock = await put("ws/pnpm-lock.yaml", {
    lockfileVersion: "9.0", importers: { alpha: importer, beta: importer },
    packages: { [key]: { resolution: { integrity: a.integrity } } }, snapshots: { [key]: {} },
  });
  const projects = ["ws/alpha", "ws/beta", "range"];
  for (const project of projects) {
    await put(project + "/jr.yaml", {});
    await put(project + "/package.json", { dependencies: { "just-run": "0.2.x" } });
  }
  const input = { ...scope, projects: projects.map(file), action: "add" as const, id: b.id };
  const preview = await plan(dir, input);
  assert.deepEqual(preview.projects.map(project => project.status), ["unchanged", "unchanged", "conflict"]);
  assert.match(preview.projects[2].after?.reason ?? "", /歧义/);
  const confirm = { ...input, confirm: preview.token };
  await assert.rejects(plan(dir, { ...confirm, projects: [file("range")] }), /确认/);
  await put("ws/beta/jr.yaml", { name: "new" });
  await assert.rejects(plan(dir, confirm), /确认/);
  const second = await plan(dir, input);
  await writeFile(lock, (await readFile(lock, "utf8")) + "\n");
  await assert.rejects(plan(dir, { ...input, confirm: second.token }), /确认/);
  const current = { ...input, confirm: (await plan(dir, input)).token };
  await writeFile(b.bins.jr, "modified");
  await assert.rejects(plan(dir, current), /摘要|候选/);
  assert.deepEqual(await readFile(catalog), original);
});

test("读中同内容替换项目输入，丢弃整轮预检", async t => {
  const lab = await deployment(t);
  const { dir, file, put, add, scope } = lab;
  const a = await host(lab, "0.4.0");
  const b = await host(lab, "0.4.0", "other");
  await add(a.id, true);
  await add(b.id);
  await put("app/jr.yaml", {});
  const path = await put("app/package.json", {});
  const replacement = await put("other.json", {});
  const input = { ...scope, projects: [file("app")], action: "switch" as const, id: b.id };
  const preview = await plan(dir, input);
  assert.equal(preview.changed, true);
  let replaced = false;
  const read = fs.readFile;
  const stub = t.mock.method(fs, "readFile", async (...args: Parameters<typeof read>) => {
    const data = await read(...args);
    if (args[0] === path && !replaced) {
      await rename(replacement, path);
      replaced = true;
    }
    return data;
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(plan(dir, input), /变化/);
    assert.equal(replaced, true);
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
  await assert.rejects(plan(dir, { ...input, confirm: preview.token }), /确认/);
  assert.equal((await readState(dir)).pointer.id, a.id);
});

test("Home 的锁或链接变化使确认失效；切换和回退保留 Home 及服务启动来源", async t => {
  const lab = await deployment(t);
  const { dir, home, put, add, scope, pointer } = lab;
  const a = await host(lab, "0.4.0");
  const b = await host(lab, "0.2.0");
  await add(a.id, true);
  await add(b.id);
  const input = { ...scope, action: "switch" as const, id: b.id };
  const manifest = await put("home/jr.yaml", "invalid: [");
  assert.equal((await plan(dir, input)).homes[0].commands, "unknown");
  await writeFile(manifest, "plugins: {ink: ./tool/jr.yaml, server: ../feed/jr.yaml}\n");
  // 服务绑定的版本既不是当前默认版，也不是切换目标。
  const service = {
    name: "just-run", version: "0.3.0", source: "../feed/jr.yaml", platform: "default",
    artifacts: { "host.mjs": { url: "./host.mjs", sha256: "a".repeat(64) } },
    exports: { cli: { "global-jr": "host.mjs" } }, plugins: {},
  };
  const lock = await put("home/jr.lock", { plugins: { server: service } });
  const link = await put("home/bin/tool", "user command");
  await put("home/instances/local/config.json", { name: "local" });
  const original = await readFile(pointer);
  const before = await plan(dir, input);
  // 仅改变制品，服务的别名、来源和版本不变。
  service.artifacts["host.mjs"].sha256 = "b".repeat(64);
  await writeFile(lock, JSON.stringify({ plugins: { server: service } }));
  await assert.rejects(plan(dir, { ...input, confirm: before.token }), /确认/);
  assert.deepEqual(await readFile(pointer), original);
  const { token } = await plan(dir, input);
  // 两份命令都无法静态识别，不能只凭链接分类沿用确认。
  await writeFile(link, "user edit");
  await assert.rejects(plan(dir, { ...input, confirm: token }), /确认/);
  assert.deepEqual(await readFile(pointer), original);
  assert.equal(await readFile(link, "utf8"), "user edit");

  async function homeState() {
    const entries = await readdir(home, { recursive: true });
    return Promise.all(entries.sort().map(async name => {
      const path = join(home, name);
      const info = await fs.lstat(path, { bigint: true });
      return [name, info.ino, info.mode, info.mtimeNs, info.isFile() && await readFile(path)];
    }));
  }
  const kept = await homeState();
  for (const request of [input, { ...scope, action: "rollback" }] as const) {
    const preview = await plan(dir, request);
    assert.deepEqual(preview.writes, [pointer]);
    assert.partialDeepStrictEqual(preview.homes[0], {
      links: [{ file: await fs.realpath(link), status: "unknown", action: "preserve" }],
      service: {
        online: "unknown", changed: false, instances: ["local"],
        next: { status: "declared", alias: "server", version: "0.3.0", source: "../feed/jr.yaml" },
      },
    });
    assert.deepEqual(await homeState(), kept);
    assert.equal((await plan(dir, { ...request, confirm: preview.token })).applied, true);
    assert.deepEqual(await homeState(), kept);
  }
});
