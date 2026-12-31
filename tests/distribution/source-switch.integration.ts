// node tests/distribution/source-switch.integration.ts <已安装 JR 的 just-run.min.mjs>
import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { hash } from "node:crypto";
import {
  cpSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";

let step = "用法：node source-switch.integration.ts <已安装 JR 的 just-run.min.mjs>";
try {
  assert(process.argv.length === 3 && process.argv[2].trim());
  const cli = resolve(process.argv[2]);
  step = "准备隔离环境和同版发行副本";
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr switch "));
  const root = realpathSync(lab.path);
  const home = join(root, "home");
  const bin = join(home, "bin");
  const manifest = join(home, "jr.yaml");
  const lock = join(home, "jr.lock");
  const windows = process.platform === "win32";
  const env = {
    HOME: root, USERPROFILE: root, JR_HOME: home, TMP: root, TEMP: root, TMPDIR: root,
    PATH: dirname(process.execPath) + (windows ? "" : ":/usr/bin:/bin"),
    SystemRoot: process.env.SystemRoot, PATHEXT: ".EXE;.CMD",
  };
  const options = { encoding: "utf8", windowsHide: true, timeout: 30_000 } as const;
  const invoke = (...args: string[]) => spawnSync(process.execPath, ["--no-global-search-paths", cli, ...args], {
    ...options, cwd: root, env: { ...env, JR_INVOKED_AS: "global-jr" },
  });
  function output(result: SpawnSyncReturns<string>) {
    if (result.error || result.status !== 0) {
      step += result.error ? "（子进程异常）" : "（退出码 " + result.status + "）";
      assert.fail();
    }
    const value: unknown = JSON.parse(result.stdout);
    assert(value && typeof value === "object" && !Array.isArray(value));
    return value as Record<string, unknown>;
  }
  const jr = (...args: string[]) => output(invoke(...args));

  // 两份清单和入口逐字节相同，只有新进程的实际启动路径能区分直链目标。
  const release = { name: "demo", version: "0.2.0" };
  const linked = ["jr-magpie", "system-one"];
  const filename = (name: string) => name + (windows ? ".cmd" : "");
  const code = 'console.log(JSON.stringify({name:process.env.JR_INVOKED_AS,entry:process.argv[1]}));';
  const artifact = { url: "./main.mjs", sha256: hash("sha256", code) };
  const a = join(root, "A", "jr.yaml");
  const b = join(root, "B", "jr.yaml");
  mkdirSync(dirname(a));
  writeFileSync(join(dirname(a), "main.mjs"), code);
  writeFileSync(a, JSON.stringify({
    ...release, exports: { cli: { "jr-magpie": "main.mjs", "system-one": "main.mjs", object: "main.mjs" } },
    artifacts: { default: { "main.mjs": artifact } },
  }));
  cpSync(dirname(a), dirname(b), { recursive: true });

  step = "启用 A 并仅链接 jr-magpie、system-one";
  const { manifests } = jr("use", a);
  assert(Array.isArray(manifests) && typeof manifests[0] === "string");
  const first = { ...release, source: a, directory: dirname(manifests[0]) };
  for (const name of linked) jr("link", name);
  const files = linked.map(filename).sort();
  function snapshot() {
    assert.deepEqual(readdirSync(bin).sort(), files);
    return [manifest, lock, ...files.map(file => join(bin, file))].map(file => readFileSync(file));
  }

  function verify(expected: typeof first, phase: string, original?: Buffer[]) {
    step = phase + "：核对声明、锁和 deps";
    const source = relative(home, expected.source).split(sep).join("/");
    assert.partialDeepStrictEqual(jr("inspect", manifest), { plugins: { demo: source } });
    assert.partialDeepStrictEqual(JSON.parse(readFileSync(lock, "utf8")), {
      plugins: { demo: { ...release, source, artifacts: { "main.mjs": artifact } } },
    });
    assert.partialDeepStrictEqual(jr("deps", release.name), { alias: release.name, ...expected });
    const entry = join(expected.directory, "main.mjs");
    step = phase + "：核对 global-jr object 和已授权的短命令集合";
    assert.deepEqual(jr("object"), { name: "object", entry });
    const state = snapshot();
    if (original) {
      step = phase + "：核对 A 的声明、锁和链接原文";
      assert.deepEqual(state, original);
    }
    for (const name of linked) {
      step = phase + "：执行并核对直链 " + name;
      // cmd 只接收固定相对文件名，不解析带空格的临时路径，也不从 PATH 找短命令。
      const opts = { ...options, cwd: bin, env };
      const result = windows
        ? spawnSync(process.env.ComSpec!, ["/d", "/v:off", "/c", ".\\" + filename(name)], opts)
        : spawnSync(join(bin, name), [], opts);
      assert.deepEqual(output(result), { name, entry });
    }
    return state;
  }
  const initial = verify(first, "初始 A");
  step = "B 缺少入口清单时应拒绝准备并保留 A";
  // 仅移走 main.mjs 不足以制造缺件：相同摘要可复用 A 的内容仓。
  renameSync(b, b + ".missing");
  const prepare = ["switch-source", release.name, "--prepare", b];
  const failed = invoke(...prepare);
  assert(!failed.error && failed.status === 1 && failed.stderr.includes("ENOENT"));
  verify(first, "缺件后 A", initial);
  step = "准备 B，保留 A 的声明、锁和链接";
  renameSync(b + ".missing", b);
  const prepared = jr(...prepare);
  const { candidate } = prepared;
  assert(typeof candidate === "string" && prepared.applied === false);
  const second = { ...release, source: b, directory: dirname(candidate) };
  assert.partialDeepStrictEqual(prepared, second);
  assert(relative(first.directory, second.directory));
  assert.deepEqual(snapshot(), initial);

  function switchTo(before: typeof first, after: typeof first, flag: "--candidate" | "--rollback", value: string) {
    step = "只读预览 " + flag + " 的来源和直链变化";
    const args = ["switch-source", release.name, flag, value];
    const previous = snapshot();
    const preview = jr(...args);
    assert.partialDeepStrictEqual(preview, { applied: false, before, after });
    const entry = { module: "main.mjs", sha256: artifact.sha256 };
    for (const name of [...linked, "object"]) {
      assert.partialDeepStrictEqual(preview.commands, [{ name, change: "provider", before: entry, after: entry }]);
    }
    assert(Array.isArray(preview.links) && preview.links.length === 3);
    for (const name of linked) {
      assert.partialDeepStrictEqual(preview.links, [{
        name, file: join(bin, filename(name)), action: "retarget",
        before: join(before.directory, "main.mjs"), after: join(after.directory, "main.mjs"),
      }]);
    }
    assert.partialDeepStrictEqual(preview.links, [{ name: "object", action: "none" }]);
    assert.deepEqual(snapshot(), previous);
    assert(typeof preview.token === "string" && preview.token);
    step = "确认 " + flag;
    const result = jr(...args, "--confirm", preview.token);
    assert(result.applied === true && typeof result.rollback === "string" && result.rollback);
    return result.rollback;
  }
  const rollback = switchTo(first, second, "--candidate", candidate);
  verify(second, "切至 B");
  switchTo(second, first, "--rollback", rollback);
  verify(first, "切回 A", initial);
  step = "清理临时目录";
} catch {
  // 不回显子进程输出、路径、确认值或含原始数据的断言差异。
  console.error("换源制品复验失败：" + step);
  process.exitCode = 1;
}
if (!process.exitCode) {
  console.log(process.platform, process.version, "同版同内容换源通过：缺件保留 A，A → B → A；jr-magpie、system-one 改指，object 始终未链接");
}
