// node tests/installation/pnpm.integration.ts：真实 pnpm 11.9.0，只用本地目录、压缩包与独立缓存。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtempDisposable, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { parse, parseDocument } from "yaml";
import { object } from "@just-run/contracts/values";

// 从首次导入一直观察到真正校验随版清单，避免只检查静态依赖。
const unrelated = ["sources", "dsl"].map(name => new URL("../../plugins/" + name + "/", import.meta.url).href);
const model = import.meta.resolve("@just-run/contracts");
const loaded: string[] = [];
const hooks = registerHooks({ load(url, context, next) {
  if (url === model || unrelated.some(prefix => url.startsWith(prefix))) loaded.push(url);
  return next(url, context);
} });
const { runPnpm, withPnpm } = await import("../../plugins/pnpm/pnpm.ts");

await using lab = await mkdtempDisposable(join(tmpdir(), "jr pnpm-"));
const at = (name: string) => join(lab.path, name);
const read = (name: string) => readFile(at(name), "utf8");
async function put(name: string, value: unknown) {
  await mkdir(dirname(at(name)), { recursive: true });
  await writeFile(at(name), typeof value === "string" ? value : JSON.stringify(value));
}
process.env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  JR_HOME: at("home"), HOME: lab.path, USERPROFILE: lab.path, APPDATA: at("roaming"), LOCALAPPDATA: at("local"),
  XDG_CACHE_HOME: at("cache"), XDG_CONFIG_HOME: at("config"), XDG_DATA_HOME: at("data"),
  PNPM_HOME: at("pnpm"), PNPM_CONFIG_STORE_DIR: at("store"), PNPM_CONFIG_OFFLINE: "true",
  TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path, CI: "true",
};

const done = async () => {};
const hook = "require('fs').writeFileSync(process.env.JR_HOME + '.ran', 'ran')";
const script = "node .pnpmfile.cjs";
async function version(project: string) {
  const pkg: unknown = JSON.parse(await read(project + "/node_modules/stamp/package.json"));
  assert(object(pkg) && typeof pkg.version === "string");
  return pkg.version;
}
async function checkRemoved(project: string) {
  const text = await read(project + "/package.json");
  const pkg: unknown = JSON.parse(text);
  assert(object(pkg));
  assert(pkg.dependencies === undefined || (object(pkg.dependencies) && !("stamp" in pkg.dependencies)));
  assert(!existsSync(at(project + "/node_modules/stamp")));
  return { pkg, text };
}
for (const n of [1, 2]) {
  await put(n + "/package.json", {
    name: "stamp", version: n + ".0.0", scripts: { prepack: script, prepare: script, install: script },
  });
  await put(n + "/.pnpmfile.cjs", hook);
  await runPnpm(at(String(n)), ["pack", "--out", at(n + ".tgz")]);
}
assert(!existsSync(at("home.ran")), "pack 执行了脚本或钩子");

await test("随版清单验名、查重不加载 Sources、DSL 或动作模型，安装成功才接入", async t => {
  t.after(() => hooks.deregister());
  await put("catalog/package.json", { dependencies: { stamp: "file:../1.tgz" } });
  await put("resources/packages/bundled.json", ["first", "last"]);
  await put("resources/packages/first/package.json", { name: "@lab/stamp", version: "1.0.0" });
  const last = "resources/packages/last/package.json";
  let applied = 0;
  const install = () => withPnpm({ directory: at("catalog"), operation: "install" }, async () => {
    applied++;
    return version("catalog");
  }, at("resources"));
  // 同名不同版仍冲突；同一短名在另一个作用域则合法。
  for (const [name, reason] of [
    ["@lab/CON.txt", /name/], [42, /name/], ["@lab/stamp", /唯一包名|重[复名]/],
  ] as const) {
    await put(last, { name, version: "2.0.0" });
    await assert.rejects(install(), error => {
      assert(error instanceof Error && error.message.includes(at(last)));
      assert.match(error.message.replaceAll(at(last), ""), reason);
      return true;
    }, String(name));
    assert.equal(applied, 0);
    assert(!existsSync(at("catalog/pnpm-lock.yaml")));
    assert(!existsSync(at("catalog/node_modules")));
  }
  await put(last, { name: "@other/stamp", version: "2.0.0" });
  assert.equal(await install(), "1.0.0");
  assert.equal(applied, 1);
  assert.deepEqual(loaded, []);
});

await test("管理器、锁或工作区写入范围冲突时不改项目", async () => {
  for (const [name, file, data, error] of [
    ["manager", "package.json", { packageManager: "pnpm@10.1.0" }, /packageManager/],
    ["engine", "package.json", { devEngines: { packageManager: { name: "npm" } } }, /devEngines/],
    ["foreign", "yarn.lock", "", /yarn\.lock/],
    ["lock", "pnpm-lock.yaml", "lockfileVersion: '6.0'", /pnpm-lock\.yaml/],
    ["redirect", "pnpm-workspace.yaml", "lockfileDir: ../other", /lockfileDir/],
    ["hooks", "pnpm-workspace.yaml", "configDependencies: {plugin: 1.0.0}", /configDependencies/],
  ] as const) {
    await put(name + "/" + file, data);
    const original = await read(name + "/" + file);
    await assert.rejects(withPnpm({ directory: at(name), operation: "add", target: at("1") }, done), error);
    assert.equal(await read(name + "/" + file), original);
    assert(!existsSync(at(name + "/node_modules")));
    if (file !== "package.json") assert(!existsSync(at(name + "/package.json")));
    if (file !== "pnpm-lock.yaml") assert(!existsSync(at(name + "/pnpm-lock.yaml")));
  }
  assert(!existsSync(at("other")));
});

await test("上级 npm 工作区拒绝成员写入，不误拦同目录树里的独立项目", async () => {
  await put("npm/package-lock.json", {});
  await put("npm/apps/a/package.json", { name: "a" });
  const add = (dir: string) => withPnpm({ directory: at(dir), operation: "add", target: at("1") }, done);
  for (const workspaces of [["apps/*"], { packages: ["./apps/*/"] }]) {
    await put("npm/package.json", { packageManager: "npm@11.9.0", workspaces });
    await assert.rejects(add("npm/apps/a"), /上级工作区/);
    assert.deepEqual(JSON.parse(await read("npm/apps/a/package.json")), { name: "a" });
    assert(!existsSync(at("npm/apps/a/pnpm-lock.yaml")));
    assert(!existsSync(at("npm/apps/a/node_modules")));
  }
  await put("npm/independent/package.json", { name: "independent" });
  await add("npm/independent");
  assert.equal(await version("npm/independent"), "1.0.0");
});

await test("全局 virtualStoreDir 不能让失败的安装在项目外留下模块", async () => {
  await put("config/pnpm/config.yaml", { virtualStoreDir: at("external") });
  await put("consumer/package.json", { private: true });
  try {
    const input = { directory: at("consumer"), operation: "add", target: at("1.tgz") } as const;
    await assert.rejects(withPnpm(input, async () => {
      assert.equal(await version("consumer"), "1.0.0");
      await put("consumer/package.json", { private: true, description: "用户在接入期间编辑" });
      throw new Error("接入失败");
    }), /接入失败/);
    assert.partialDeepStrictEqual(JSON.parse(await read("consumer/package.json")), { description: "用户在接入期间编辑" });
    assert(!existsSync(at("external")));
    assert(!existsSync(at("consumer/node_modules")));
    assert(!existsSync(at("consumer/pnpm-lock.yaml")));
  } finally {
    await rename(at("config/pnpm/config.yaml"), at("saved-config.yaml"));
  }
});

await test("无锁时普通 install 初装；冻结拒绝缺锁或声明变化，显式 update 才换包", async () => {
  const directory = at("fresh");
  let applied = 0;
  const frozen = () => withPnpm({ directory, operation: "install", frozenLockfile: true }, async () => ++applied);
  await put("fresh/package.json", { dependencies: { stamp: "file:../1.tgz" } });
  await assert.rejects(frozen(), /pnpm-lock\.yaml/);
  assert(!existsSync(at("fresh/pnpm-lock.yaml")));
  assert(!existsSync(at("fresh/node_modules")));
  const installed = await withPnpm({ directory, operation: "install" }, () => version("fresh"));
  assert.equal(installed, "1.0.0");
  const lock = await read("fresh/pnpm-lock.yaml");
  await put("fresh/package.json", { dependencies: { stamp: "file:../2.tgz" } });
  await assert.rejects(frozen(), /OUTDATED_LOCKFILE/);
  assert.equal(applied, 0);
  assert.equal(await read("fresh/pnpm-lock.yaml"), lock);
  assert.equal(await version("fresh"), "1.0.0");
  await withPnpm({ directory, operation: "update", target: "stamp" }, done);
  assert.equal(await version("fresh"), "2.0.0");
  assert.notEqual(await read("fresh/pnpm-lock.yaml"), lock);
});

await test("清单被其他进程占用时，仍还原可恢复的锁和模块", async () => {
  const directory = at("busy");
  await put("busy/package.json", { dependencies: { stamp: "file:../1.tgz" } });
  await withPnpm({ directory, operation: "install" }, done);
  const lock = await read("busy/pnpm-lock.yaml");
  await assert.rejects(withPnpm({ directory, operation: "add", target: at("2.tgz") }, async () => {
    assert.equal(await version("busy"), "2.0.0");
    // 跨平台构造一个不能被文件替换的清单路径。
    await rename(at("busy/package.json"), at("busy/edited.json"));
    await mkdir(at("busy/package.json"));
    throw new Error("接入失败");
  }), /package\.json.*恢复失败/);
  assert.equal(await read("busy/pnpm-lock.yaml"), lock);
  assert.equal(await version("busy"), "1.0.0");
});

await test("接入、冻结、定向更新和移除不执行钩子，失败时恢复旧包和原锁", async () => {
  const directory = at("app");
  await put("app/package.json", { private: true, scripts: { preinstall: script, "pnpm:devPreinstall": script } });
  await put("app/.pnpmfile.cjs", hook);
  await withPnpm({ directory, operation: "add", target: at("1") }, done);
  const state = () => Promise.all([read("app/package.json"), read("app/pnpm-lock.yaml"), version("app")]);
  const saved = await state();
  assert.equal(saved[2], "1.0.0");
  const pkg: unknown = JSON.parse(saved[0]);
  assert(object(pkg) && object(pkg.dependencies) && typeof pkg.dependencies.stamp === "string");
  assert.match(pkg.dependencies.stamp, /^link:.*1$/);
  assert.partialDeepStrictEqual(parse(saved[1]), {
    importers: { ".": { dependencies: { stamp: { specifier: pkg.dependencies.stamp } } } },
  });
  await rename(at("app/node_modules"), at("old"));
  await withPnpm({ directory, operation: "install", frozenLockfile: true }, done);
  assert.deepEqual(await state(), saved);

  let during;
  await assert.rejects(withPnpm({ directory, operation: "install", target: at("2.tgz") }, async () => {
    during = await version("app");
    await put("app/note", "keep");
    throw new Error("接入失败");
  }), /接入失败/);
  assert.equal(during, "2.0.0");
  assert.deepEqual(await state(), saved);
  // Windows 文件型链接也可能读到下级 package.json；JR 必须能解析包目录本身。
  assert.equal(await realpath(at("app/node_modules/stamp")), await realpath(at("1")));
  assert.equal(await read("app/note"), "keep");
  await assert.rejects(withPnpm({ directory, operation: "add", target: at("missing.tgz") }, done), /pnpm add/);
  assert.deepEqual(await state(), saved);
  await withPnpm({ directory, operation: "update", target: "stamp" }, done);
  assert.equal(await version("app"), "1.0.0");
  await withPnpm({ directory, operation: "remove", target: "stamp" }, done);
  await checkRemoved("app");
  assert(!existsSync(at("home.ran")));
});

await test("移除普通包后，使用方引用的 package.json 超限时恢复声明和锁", async () => {
  const { manageDependencies } = await import("../../plugins/install/install.ts");
  const { readAll } = await import("../../plugins/declarations/manifest.ts");
  const file = at("referenced/jr.yaml");
  const remove = () => manageDependencies("remove", { target: "stamp" }, file);
  // 64 层数组的紧凑原文只需约 16 KiB。按两空格缩进写回时，8192 项仅缩进就超过 1 MiB。
  let metadata: unknown = Array<number>(8192).fill(0);
  for (let depth = 1; depth < 64; depth++) metadata = [metadata];
  const pkg = JSON.stringify({
    name: "app", version: "1.0.0", dependencies: { stamp: "link:../1" }, metadata,
  }).replace("{", "{\n  ");
  const manifest = "version: ./package.json#/version\n";
  const lock = `lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      stamp: {specifier: 'link:../1', version: 'link:../1'}
`;
  await put("referenced/package.json", pkg);
  await put("referenced/jr.yaml", manifest);
  await put("referenced/pnpm-lock.yaml", lock);
  assert.equal((await readAll(file)).version, "1.0.0");
  await assert.rejects(remove(), /\/version.*package\.json.*超限/);
  assert.equal(await read("referenced/package.json"), pkg);
  assert.equal(await read("referenced/jr.yaml"), manifest);
  assert.equal(await read("referenced/pnpm-lock.yaml"), lock);
  assert(!existsSync(at("referenced/node_modules")));
  assert(!existsSync(at("referenced/jr.lock")));

  // 同样的文本放在附加数据中不是引用，普通包元数据可以超过 JR 文档限额。
  await put("referenced/jr.yaml", "extra: ./package.json#/version\n");
  await remove();
  const written = await checkRemoved("referenced");
  assert(Buffer.byteLength(written.text) > 1024 * 1024);
  assert.equal(written.pkg.version, "1.0.0");
  assert.deepEqual(written.pkg.metadata, metadata);
  const updated = parseDocument(await read("referenced/pnpm-lock.yaml"));
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.get("lockfileVersion"), "9.0");
  assert(!updated.hasIn(["importers", ".", "dependencies", "stamp"]));
  assert.equal((await readAll(file)).doc.extra, "./package.json#/version");
});

await test("工作区只写目标成员：共享锁回滚，冻结不补装兄弟项目", async () => {
  await put("ws/pnpm-workspace.yaml", "packages: ['apps/*']\nignorePnpmfile: false\nignoreScripts: false\n");
  await put("ws/.pnpmfile.cjs", hook);
  for (const name of ["a", "b"]) await put("ws/apps/" + name + "/package.json", { name });
  const directory = at("ws/apps/a");
  const sibling = "ws/apps/b";
  await withPnpm({ directory: at(sibling), operation: "add", target: at("1.tgz") }, done);
  const other = await read(sibling + "/package.json");
  await withPnpm({ directory, operation: "add", target: at("2.tgz") }, done);
  const member = await read("ws/apps/a/package.json");
  const lock = await read("ws/pnpm-lock.yaml");
  assert.equal(await version("ws/apps/a"), "2.0.0");
  assert.equal(await version(sibling), "1.0.0");
  assert.equal(await read(sibling + "/package.json"), other);
  await put("ws/outside/package.json", { name: "outside" });
  await assert.rejects(withPnpm({ directory: at("ws/outside"), operation: "add", target: at("1") }, done), /工作区/);
  assert(!existsSync(at("ws/outside/node_modules")));
  assert.equal(await read("ws/pnpm-lock.yaml"), lock);
  process.env.PNPM_CONFIG_STORE_DIR = at("other-store");
  try {
    await assert.rejects(withPnpm({ directory, operation: "install" }, done), /ABORTED_REMOVE_MODULES|UNEXPECTED_STORE/);
  } finally {
    process.env.PNPM_CONFIG_STORE_DIR = at("store");
  }
  assert.equal(await version(sibling), "1.0.0");
  const rollback = new Error("撤销接入");
  await assert.rejects(withPnpm({ directory, operation: "remove", target: "stamp" }, async () => {
    // 先确认移除已生效，不能把未执行的操作误判为回滚成功。
    await checkRemoved("ws/apps/a");
    const removed = await read("ws/pnpm-lock.yaml");
    assert.notEqual(removed, lock);
    execFileSync(process.execPath, [join(import.meta.dirname, "fixtures/pnpm-contender.ts")], {
      cwd: lab.path, stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, windowsHide: true,
    });
    assert.equal(await read("ws/pnpm-lock.yaml"), removed);
    assert.equal(await read(sibling + "/package.json"), other);
    assert.equal(await version(sibling), "1.0.0");
    throw rollback;
  }), error => error === rollback);
  assert.equal(await read("ws/apps/a/package.json"), member);
  assert.equal(await read("ws/pnpm-lock.yaml"), lock);
  assert.equal(await version("ws/apps/a"), "2.0.0");
  assert.equal(await version(sibling), "1.0.0");
  assert.equal(await read(sibling + "/package.json"), other);
  await rename(at(sibling + "/node_modules"), at("b-saved"));
  await rename(at("ws/apps/a/node_modules"), at("a-saved"));
  await withPnpm({ directory, operation: "install", frozenLockfile: true }, done);
  assert.equal(await version("ws/apps/a"), "2.0.0");
  assert(!existsSync(at(sibling + "/node_modules")));
  assert.equal(await read("ws/pnpm-lock.yaml"), lock);
  assert(!existsSync(at("home.ran")));
});
