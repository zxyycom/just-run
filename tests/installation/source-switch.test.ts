import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import fs, { copyFile, lstat, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join, relative } from "node:path";
import { test, type TestContext } from "node:test";
import { parse } from "yaml";
import { manageDependencies as manage } from "../../plugins/install/install.ts";
import { switchSource } from "../../plugins/manager/index.ts";
import { globalPins } from "../../plugins/sources/cache.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

const windows = process.platform === "win32";
const alias = "just-run";
const common = ["jr", "global-jr", "stamp"];

async function fixture(t: TestContext, named = false) {
  const lab = await projectWorkspace(t);
  const { file, put, path, home } = lab;
  const link = (name: string) => join(home, "bin", name + (windows ? ".cmd" : ""));
  const marker = file("initialized");
  const init = 'import {writeFileSync} from "node:fs"; writeFileSync(' + JSON.stringify(marker) + ', "loaded");';
  async function feed(dir: string, side: string, version: string, name: string, names: string[]) {
    const script = 'console.log(JSON.stringify({source:"' + side + '", key:process.env.JR_INVOKED_AS, entry:process.argv[1]}));';
    await put(dir + "/main.mjs", script);
    await put(dir + "/action.mjs", init);
    const cli = Object.fromEntries(names.map(name => [name, "main.mjs"]));
    const actions = { mark: "action.mjs", [side]: "action.mjs" };
    return put(dir + "/jr.yaml", { name, version, exports: { cli, actions }, artifacts: { default: {
      "main.mjs": { url: "./main.mjs", sha256: hash("sha256", script) },
      "action.mjs": { url: "./action.mjs", sha256: hash("sha256", init) },
    } } });
  }
  const a = await feed("A/just-run", "A", "1.0.0", alias, [...common, "obsolete", "unused"]);
  const b = await feed("B/just-run", "B", named ? "1.0.0" : "2.0.0", alias, [...common, "added", "unused"]);
  await feed("other", "other", "3.0.0", "other", ["untouched"]);
  const name = named ? "engine" : alias;
  const ref = named ? "{release: just-run, source: first, version: ^1.0.0}" : "../A/just-run/jr.yaml";
  if (named) await put("home/sources.yaml", { sources: [{ name: "first", path: "../A" }, { name: "second", path: "../B" }] });
  const manifest = await put("home/jr.yaml", "plugins:\n  " + name + ": " + ref + "\n  other: ../other/jr.yaml # keep\n");
  const lock = file("home/jr.lock");
  await manage("install", {});
  for (const target of [...common, "obsolete", "untouched"]) await manage("link", { target });
  if (!windows) {
    await fs.chmod(manifest, 0o600);
    await fs.chmod(lock, 0o640);
    await fs.chmod(link("stamp"), 0o700);
    await fs.chmod(link("obsolete"), 0o750);
  }
  const first = (await globalPins())[name];
  const prepare = named ? { alias: name, prepare: "just-run@1.0.0", source: "second" } : { alias, prepare: b };
  async function ready() {
    const result = await manage("switch-source", prepare);
    assert("candidate" in result);
    return { alias: name, candidate: result.candidate };
  }
  async function state() {
    const paths = [manifest, lock, ...[...common, "obsolete", "untouched"].map(link)];
    return Promise.all(paths.map(async path => [path, await readFile(path), (await lstat(path)).mode]));
  }
  const env = { ...process.env, HOME: file("user"), USERPROFILE: file("user"), JR_HOME: home };
  function run(command: string, args: string[], cli = false) {
    const result = spawnSync(command, args, {
      cwd: path, timeout: 30_000, encoding: "utf8", env: { ...env, JR_INVOKED_AS: cli ? "global-jr" : undefined },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  function verify(side: string, dir: string, names = common) {
    for (const key of names) {
      const command = link(key);
      const observed = windows ? run(process.env.ComSpec!, ["/d", "/c", relative(path, command)]) : run(command, []);
      assert.deepEqual(observed, { source: side, key, entry: join(dir, "main.mjs") });
    }
  }
  const cli = (...args: string[]) => run(process.execPath, [sourceLauncher, ...args], true);
  return { ...lab, feed, link, marker, init, manifest, lock, a, b, first, name, ready, state, verify, cli };
}

async function snapshot(root: string) {
  const result = [];
  for (const name of (await readdir(root, { recursive: true })).sort()) {
    const file = join(root, name);
    const info = await lstat(file, { bigint: true });
    result.push([name, info.ino, info.mode, info.ctimeNs, info.mtimeNs, info.isFile() && await readFile(file)]);
  }
  return result;
}

test("双发行源：CLI 准备、管理动作离线预览、Node 确认、CLI 切回；新进程执行原命令名和正确制品", async t => {
  const { path, file, put, cli, a, b, first, manifest, lock, link, marker, init, state, verify } = await fixture(t);
  const initial = await state();
  const untouched = await lstat(link("untouched"), { bigint: true });
  const original = JSON.parse(await readFile(lock, "utf8")).plugins;
  await assert.rejects(manage("use", { target: b }), /其他来源/);
  await assert.rejects(manage("switch-source", { alias, prepare: a }), /同一来源/);
  await assert.rejects(manage("switch-source", { alias, prepare: file("bad/jr.yaml") }), /ENOENT/);
  const { candidate } = cli("switch-source", alias, "--prepare", b);
  assert.deepEqual(await state(), initial);
  await put("app/jr.yaml", { runtime: "1.0.0", plugins: {
    local: "./module.mjs", tool: "../other/jr.yaml", missing: { release: alias, version: "^2.0.0" },
  }, exports: { actions: { demo: "./module.mjs" } } });
  await put("app/module.mjs", init);
  await put("app/jr.lock", { plugins: { tool: { ...original.other, runtime: "2.0.0" } } });
  await put("compatible/jr.yaml", { runtime: "2.0.0" });
  await put("unknown/jr.yaml", { plugins: {} });
  await put("broken/jr.yaml", { runtime: "1.0.0", plugins: { tool: "../other/jr.yaml" } });
  await put("broken/jr.lock", "not a lock");
  const projects = ["app", "compatible", "unknown", "broken", "absent"].map(file);
  const args = { alias, candidate, projects };
  await put("caller/jr.yaml", { plugins: { manage: join(import.meta.dirname, "../../plugins/manager/jr.yaml") } });
  const request = await put("request.json", { run: { "$manage.switchSource": { global: true, ...args } } });
  // 不允许重新取件，也不能靠重新打开旧源的最新版本切回。
  await rename(file("A"), file("offline-A"));
  await rename(file("B"), file("offline-B"));
  const before = await snapshot(path);
  const [{ result: preview }] = cli("run", "--in", file("caller"), request);
  assert.deepEqual(await snapshot(path), before);
  assert.partialDeepStrictEqual(preview, {
    applied: false, before: { source: first.source, version: "1.0.0" }, after: { source: b, version: "2.0.0" },
    projects: [
      { runtime: { before: "match", after: "conflict" }, providers: [
        { alias: "tool", status: "match", runtime: { before: "conflict", after: "match" } },
        { alias: "missing", status: "unknown", constraint: { before: "conflict", after: "match" } },
      ] },
      { runtime: { after: "match" } }, { runtime: { after: "unknown" } },
      { lockStatus: "unknown", runtime: { after: "conflict" }, providers: [{ alias: "tool", status: "unknown" }] },
      { status: "unknown" },
    ],
    actions: [{ name: "A", change: "removed" }, { name: "B", change: "added" }, { name: "mark", change: "provider" }],
    commands: [{ name: "obsolete", change: "removed" }, { name: "stamp", change: "provider" }],
    links: [{ name: "added", action: "none" }, { name: "obsolete", action: "remove" }, { name: "stamp", action: "retarget" }],
  });
  assert.equal(preview.after.directory, dirname(candidate));
  verify("A", preview.before.directory, [...common, "obsolete"]);
  const applied = await manage("switch-source", { ...args, confirm: preview.token });
  assert("rollback" in applied && applied.applied);
  if (!windows) assert.equal((await lstat(applied.backup)).mode & 0o077, 0);
  verify("B", dirname(candidate));
  assert.equal((await globalPins())[alias].source, b);
  assert.partialDeepStrictEqual(cli("deps", alias), { alias, source: b, directory: dirname(candidate) });
  assert.deepEqual(cli("exec", "--from", alias, "--", "stamp"), { source: "B", key: "stamp", entry: join(dirname(candidate), "main.mjs") });
  assert.deepEqual(JSON.parse(await readFile(lock, "utf8")).plugins.other, original.other);
  assert.match(await readFile(manifest, "utf8"), /# keep/);
  for (const name of ["obsolete", "added", "unused"]) assert(!existsSync(link(name)));
  const back = cli("switch-source", alias, "--rollback", applied.rollback);
  assert.partialDeepStrictEqual(back.links, [{ name: "obsolete", action: "restore" }]);
  assert.equal(back.after.source, a);
  assert.equal(cli("switch-source", alias, "--rollback", applied.rollback, "--confirm", back.token).applied, true);
  assert.partialDeepStrictEqual(cli("deps", alias), { alias, source: a, directory: preview.before.directory });
  verify("A", preview.before.directory, [...common, "obsolete"]);
  assert.deepEqual(await state(), initial);
  assert.equal((await lstat(link("untouched"), { bigint: true })).ctimeNs, untouched.ctimeNs);
  assert(!existsSync(marker));
});

test("换源预览不为纯动作依赖读取目录源配置，仍核对动作冲突", async t => {
  const { feed, put, manifest, ready } = await fixture(t);
  await feed("lib/helper", "extra", "1.0.0", "helper", []);
  const sources = await put("home/sources.yaml", { sources: [{ name: "lib", path: "../lib" }] });
  await manage("use", { target: "helper", source: "lib" });
  const args = await ready();
  const reads = t.mock.method(fs, "readFile");
  syncBuiltinESMExports();
  try {
    const preview = await manage("switch-source", args);
    assert("token" in preview);
    assert.partialDeepStrictEqual(preview.links, [{ name: "stamp", action: "retarget" }]);
    assert(!reads.mock.calls.some(call => call.arguments[0] === sources));
  } finally {
    reads.mock.restore();
    syncBuiltinESMExports();
  }
  await fs.appendFile(manifest, "exports: {actions: {helper.mark: ../other/action.mjs}}\n");
  await assert.rejects(manage("switch-source", args), /最终名称冲突 helper\.mark/);
});

test("同名同版同内容换源：stamp 改指新目录，未链接的 unused 不建链", async t => {
  const { a, b, ready, verify, link } = await fixture(t);
  await fs.cp(dirname(a), dirname(b), { recursive: true });
  const args = await ready();
  const preview = await manage("switch-source", args);
  assert("token" in preview);
  assert.partialDeepStrictEqual(preview, {
    before: { source: a }, after: { source: b, directory: dirname(args.candidate) },
    links: [{ name: "stamp", action: "retarget" }, { name: "unused", action: "none" }],
  });
  assert.notEqual(preview.before.directory, preview.after.directory);
  // 副本仍输出 A，必须看新进程实际启动的文件才能识别旧直链。
  verify("A", preview.before.directory, ["stamp"]);
  await manage("switch-source", { ...args, confirm: preview.token });
  assert.equal((await globalPins())[alias].source, b);
  verify("A", dirname(args.candidate), ["stamp"]);
  assert(!existsSync(link("unused")));
});

test("具名源同版不同制品：保留 use 冲突，切回原别名、约束和曾撤掉的直链", async t => {
  const { name, manifest, ready, verify, link, file } = await fixture(t, true);
  await assert.rejects(manage("use", { target: name, source: "second" }), /冲突/);
  const args = { ...await ready(), global: true };
  const review = await switchSource(args);
  assert("token" in review);
  assert.equal(review.before.version, review.after.version);
  assert.equal(review.before.constraint, "^1.0.0");
  assert.equal(review.after.constraint, "1.0.0");
  assert.notEqual(review.before.directory, review.after.directory);
  const applied = await switchSource({ ...args, confirm: review.token });
  assert("rollback" in applied);
  verify("B", review.after.directory, ["stamp"]);
  assert.deepEqual(parse(await readFile(manifest, "utf8")).plugins.engine, { release: alias, source: "second", version: "1.0.0" });
  const rollback = { global: true, alias: name, rollback: applied.rollback };
  // 没有完成标记的记录只能供人工核对。后来主动撤掉的链接不能作为换源丢失的导出来恢复。
  await rename(applied.backup + ".done", file("done"));
  await assert.rejects(switchSource(rollback), /完整换源记录/);
  await rename(file("done"), applied.backup + ".done");
  await manage("unlink", { target: "jr" });
  await writeFile(manifest, (await readFile(manifest, "utf8")) + "# changed later\n");
  await writeFile(link("obsolete"), "foreign");
  const blocked = await switchSource(rollback);
  assert("blocked" in blocked && !("token" in blocked));
  assert.partialDeepStrictEqual(blocked.links, [{ name: "obsolete", action: "blocked" }]);
  await assert.rejects(switchSource({ ...rollback, confirm: review.token }), /归属/);
  assert.equal(await readFile(link("obsolete"), "utf8"), "foreign");
  await rename(link("obsolete"), file("kept"));
  const back = await switchSource(rollback);
  assert("token" in back);
  assert.partialDeepStrictEqual(back.links, [{ name: "jr", action: "none" }, { name: "obsolete", action: "restore" }]);
  await switchSource({ ...rollback, confirm: back.token });
  assert(!existsSync(link("jr")));
  assert.match(await readFile(manifest, "utf8"), /# changed later/);
  verify("A", review.before.directory, ["stamp", "obsolete"]);
  assert.deepEqual(parse(await readFile(manifest, "utf8")).plugins.engine, { release: alias, source: "first", version: "^1.0.0" });
});

test("锁里有源名不能代替显式声明；目录源迁址后须核对仍指旧缓存的直链", async t => {
  const { name, manifest, ready, file, put, verify, link } = await fixture(t, true);
  const declared = await readFile(manifest, "utf8");
  await writeFile(manifest, declared.replace("source: first, ", ""));
  await assert.rejects(ready(), /已指定来源/);
  await writeFile(manifest, declared);
  const args = await ready();
  const preview = await manage("switch-source", args);
  assert("token" in preview);
  const originalLink = await readFile(link("stamp"));
  await rename(file("A"), file("moved"));
  await put("home/sources.yaml", { sources: [{ name: "first", path: "../moved" }, { name: "second", path: "../B" }] });
  await manage("install", { target: name });
  await assert.rejects(manage("switch-source", { ...args, confirm: preview.token }), /未指向当前锁定目录/);
  assert.deepEqual(await readFile(link("stamp")), originalLink);
  verify("A", preview.before.directory, ["stamp"]);
});

test("只读预览不取安装锁；项目、链接、候选原件同内容替换或核对范围变化均使确认失效", async t => {
  const { file, home, manifest, lock, link, ready, put, state, verify } = await fixture(t);
  const project = await put("app/jr.yaml", {});
  const args = { ...await ready(), projects: [file("app")] };
  const initial = await state();
  const { lockStore } = await import("../../plugins/paths/file-lock.ts");
  const guard = await lockStore(home);
  try {
    const preview = await manage("switch-source", args);
    assert("token" in preview);
    await assert.rejects(manage("switch-source", { ...args, confirm: preview.token }), /无法独占/);
  } finally {
    await guard.unlock();
  }
  await assert.rejects(manage("switch-source", args, manifest), /全局/);
  await assert.rejects(manage("switch-source", { alias, candidate: project }), /本 Home/);
  await assert.rejects(switchSource({ ...args, in: home, global: true }), /不支持字段 in/);
  await assert.rejects(switchSource(args), /global: true/);
  await fs.symlink(home, file("alias"), windows ? "junction" : "dir");
  await assert.rejects(manage("switch-source", { ...args, projects: [file("alias")] }), /不能指向全局/);
  const review = await manage("switch-source", args);
  assert("token" in review);
  await assert.rejects(manage("switch-source", { ...args, projects: [], confirm: review.token }), /确认/);
  const entry = join(dirname(args.candidate), "main.mjs");
  for (const target of [project, manifest, lock, link("stamp"), entry]) {
    const preview = await manage("switch-source", args);
    assert("token" in preview);
    const replacement = file("replacement");
    await copyFile(target, replacement);
    if (target === entry) await rename(target, file("readonly"));
    await rename(replacement, target);
    await assert.rejects(manage("switch-source", { ...args, confirm: preview.token }), /确认/);
  }
  await rename(link("stamp"), file("saved"));
  const foreign = (await readFile(file("saved"), "utf8")) + "# not managed";
  await writeFile(link("stamp"), foreign);
  const blocked = await manage("switch-source", args);
  assert("blocked" in blocked && !("token" in blocked));
  await assert.rejects(manage("switch-source", { ...args, confirm: review.token }), /归属/);
  assert.equal(await readFile(link("stamp"), "utf8"), foreign);
  await rename(file("saved"), link("stamp"));
  await rename(entry, file("missing"));
  await assert.rejects(manage("switch-source", args), /缺失/);
  await assert.rejects(manage("switch-source", { ...args, confirm: review.token }), /缺失/);
  assert.deepEqual(await state(), initial);
  assert(!existsSync(file("home/source-switches")));
  verify("A", review.before.directory, ["stamp"]);
});

async function operation(t: TestContext) {
  const lab = await fixture(t);
  const args = await lab.ready();
  const preview = await manage("switch-source", args);
  assert("token" in preview);
  const { before, after } = preview;
  const initial = await lab.state();
  const run = () => manage("switch-source", { ...args, confirm: preview.token });
  async function failure(error: RegExp) {
    syncBuiltinESMExports();
    let reason = "";
    try {
      await assert.rejects(run, cause => {
        assert(cause instanceof Error);
        reason = cause.message;
        return error.test(reason);
      });
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
    const dir = lab.file("home/source-switches");
    const [name] = await readdir(dir);
    const backup = join(dir, name);
    assert(reason.includes(backup), reason);
    assert(!existsSync(backup + ".done"));
    const saved = JSON.parse(await readFile(backup, "utf8"));
    assert.equal(saved.manifest.text, initial[0][1].toString());
    assert.equal(saved.lock.text, initial[1][1].toString());
    assert.equal(saved.before, before.directory);
    assert.equal(saved.after, after.directory);
    assert.partialDeepStrictEqual(saved.links, [{ name: "obsolete", body: initial[5][1].toString() }]);
    return reason;
  }
  return { ...lab, args, preview, initial, failure, run };
}

test("备份落盘期间空缺命令被占用，第一条旧链也不撤", async t => {
  const { failure, link, initial, state } = await operation(t);
  const deployed = await lstat(link("jr"), { bigint: true });
  const write = fs.writeFile;
  t.mock.method(fs, "writeFile", async (...args: Parameters<typeof write>) => {
    await write(...args);
    if (String(args[0]).endsWith(".json")) await write(link("added"), "external");
  });
  await failure(/核对期间已变化/);
  assert.equal((await lstat(link("jr"), { bigint: true })).ctimeNs, deployed.ctimeNs);
  assert.deepEqual(await state(), initial);
  assert.equal(await readFile(link("added"), "utf8"), "external");
});

for (const phase of ["撤链", "声明", "锁", "建链"]) {
  test("换源在" + phase + "中断，逆序恢复原件、权限和实际命令来源", async t => {
    const { manifest, lock, initial, failure, state, verify, preview, link, run } = await operation(t);
    const oldLinks = [...common, "obsolete"].map(link);
    const fail = () => { throw new Error("injected " + phase); };
    if (phase === "撤链") {
      const remove = fs.unlink;
      let count = 0;
      t.mock.method(fs, "unlink", async (path: string) => {
        if (oldLinks.includes(path) && ++count === 2) fail();
        return remove(path);
      });
    } else if (phase === "建链") {
      const open = fs.open;
      let writes = 0;
      t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
        const handle = await open(...args);
        if (oldLinks.includes(String(args[0])) && ++writes === 2) {
          assert.equal((await globalPins())[alias].version, "2.0.0", "先保存新绑定再发布新直链");
          const write = handle.writeFile.bind(handle);
          t.mock.method(handle, "writeFile", async (data: Uint8Array) => {
            await write(data.subarray(0, 8));
            fail();
          });
        }
        return handle;
      });
    } else {
      const move = fs.rename;
      let injected = false;
      t.mock.method(fs, "rename", async (from: string, to: string) => {
        if (to === (phase === "声明" ? manifest : lock) && !injected) {
          injected = true;
          assert(!oldLinks.some(path => existsSync(path)), "写绑定前须撤下全部旧直链");
          await assert.rejects(manage("link", { target: "stamp" }), /无法独占/);
          fail();
        }
        return move(from, to);
      });
    }
    await failure(new RegExp("injected " + phase));
    assert.deepEqual(await state(), initial);
    verify("A", preview.before.directory, ["stamp", "obsolete"]);
    await assert.rejects(run, /确认/);
  });
}

test("建链失败时保留并发换入的新锁和已建链接，列出未恢复路径及原件", async t => {
  const { file, link, manifest, lock, initial, failure, preview, verify } = await operation(t);
  const open = fs.open;
  let first: string | undefined;
  let occupant: bigint | undefined;
  let changed = false;
  t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    const path = String(args[0]);
    if (!changed && common.map(link).includes(path)) {
      if (first) {
        changed = true;
        const replacement = file("same");
        await copyFile(first, replacement);
        occupant = (await lstat(replacement, { bigint: true })).ino;
        await rename(replacement, first);
        await writeFile(file("external"), "external lock");
        await rename(file("external"), lock);
        throw new Error("injected conflict");
      }
      first = path;
    }
    return open(...args);
  });
  const reason = await failure(/injected conflict.*未完成/);
  assert(first && occupant !== undefined);
  assert(reason.includes(first) && reason.includes(lock), reason);
  assert.equal((await lstat(first, { bigint: true })).ino, occupant);
  assert.equal(await readFile(lock, "utf8"), "external lock");
  assert.deepEqual(await readFile(manifest), initial[0][1]);
  const [backup] = (await readdir(dirname(first))).filter(name => name.endsWith(".bak"));
  assert(backup && reason.includes(backup));
  assert.deepEqual(await readFile(join(dirname(first), backup)), initial.find(([file]) => file === first)?.[1]);
  verify("A", preview.before.directory, ["obsolete"]);
});

test("建链成功也要复核实际发布的锁，不能提交或撤销同内容替换件", async t => {
  const { file, link, manifest, lock, initial, failure, preview, verify } = await operation(t);
  const open = fs.open;
  let occupant: bigint | undefined;
  t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
    if (args[0] === link("stamp") && !occupant) {
      await copyFile(lock, file("new"));
      occupant = (await lstat(file("new"), { bigint: true })).ino;
      await rename(file("new"), lock);
    }
    return open(...args);
  });
  const reason = await failure(/写入期间文件已变化.*未完成/);
  assert(occupant !== undefined && reason.includes(lock));
  assert.equal((await lstat(lock, { bigint: true })).ino, occupant);
  assert.deepEqual(await readFile(manifest), initial[0][1]);
  verify("A", preview.before.directory, ["stamp", "obsolete"]);
});
