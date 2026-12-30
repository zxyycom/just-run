import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { symlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { test } from "node:test";
import { object } from "../../plugins/contracts/values.ts";
import { artifactDocumentation, describe, documentation, entry } from "../../plugins/declarations/inspect.ts";
import { references } from "../../plugins/declarations/references.ts";
import { queryDependencies, queryEntries } from "../../plugins/manager/discovery.ts";
import { search } from "../../plugins/manager/index.ts";
import { locked, releaseMetadata } from "../../plugins/sources/release.ts";
import { directory } from "../../plugins/sources/cache.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { runAction } from "../../plugins/cli/target.ts";
import { runStructuredCommand } from "../../plugins/local/command.ts";
import { projectWorkspace } from "../support/workspace.ts";
import { commandOrigin } from "../../plugins/cli/tree.ts";
import { readDescription } from "../../plugins/declarations/artifact.ts";

test("旧制品独立恢复转导方、声明方和动作提供方，混合身份拒绝选择", async t => {
  const { put } = await projectWorkspace(t);
  const legacy = {
    project: "editor", version: "1.0.0", resources: [], children: [],
    entries: { peek: { project: "book", version: "2.0.0", name: "read" } },
    binding: { kind: "action", action: "read", project: "text", version: "3.0.0" },
  };
  async function fixture(name: string, header: unknown) {
    const line = "//" + JSON.stringify(header) + "\n";
    const size = String(Buffer.byteLength(line)).padStart(12, "0");
    return put(name, line + "//JR-DESCRIPTION:1:" + size + size + "\n");
  }
  const data = await readDescription(await fixture("legacy.mjs", legacy), "peek", []);
  assert(data);
  assert.partialDeepStrictEqual(data, { provider: "editor", version: "1.0.0" });
  const origin = data.tree[commandOrigin];
  assert.partialDeepStrictEqual(origin, { provider: "book", version: "2.0.0", name: "read" });
  assert.deepEqual(data.binding, { kind: "action", action: "read", provider: "text", version: "3.0.0" });
  assert(!Object.hasOwn(data, "project") && origin && !Object.hasOwn(origin, "project"));
  const page = await put("guide.md", "old plugin");
  const header = { ...legacy, resources: ["guide.md"], documentation: { status: "mapped", entry: "guide.md" },
    syntax: "", action: { call: "_" } };
  const artifact = await fixture("old.mjs", header);
  const old = await queryEntries({ artifact, name: "peek" });
  assert.partialDeepStrictEqual(old, { documentation: { status: "available", entry: page } });
  assert(object(old) && !("docs" in old));
  await fixture("old.mjs", { ...header, action: { call: "_", docs: "./guide.md#旧版" } });
  assert.partialDeepStrictEqual(await queryEntries({ artifact, name: "peek" }), { docs: { status: "unknown" } });
  for (const mixed of [
    { ...legacy, provider: "editor" },
    { ...legacy, entries: { peek: { ...legacy.entries.peek, provider: "book" } } },
    { ...legacy, binding: { ...legacy.binding, provider: "text" } },
  ]) {
    const file = await fixture("mixed.mjs", mixed);
    await assert.rejects(readDescription(file, "peek", []), /公开描述损坏/);
  }
});

const observedModule = `import { writeFileSync } from "node:fs";
writeFileSync(new URL(import.meta.url + ".loaded"), "yes");
export default () => null;`;

test("声明动作与依赖查询返回同一提供方的描述，不加载业务或生成器", async t => {
  const { put, file } = await projectWorkspace(t);
  const target = await put("lib/jr.yaml", {
    name: "library", version: "1.2.0", resources: { call: "./generate.mjs" },
    exports: { actions: { read: { module: "./business.mjs", readOnly: true } } },
  });
  const page = { status: "available", entry: await put("lib/README.md", "# Library\n") };
  await put("lib/business.mjs", observedModule);
  await put("lib/generate.mjs", observedModule);
  const owner = await put("jr.yaml", { plugins: { lib: "./lib/jr.yaml" } });
  const expected = { name: "library", documentation: page, entries: [{ name: "read", kind: "action" }] };
  assert.partialDeepStrictEqual(await queryDependencies({ alias: "lib" }, owner), expected);
  await assert.rejects(describe({ file: "jr.yaml" }), /绝对路径/);
  const { registry } = await loadActions(join(import.meta.dirname, "../../plugins/declarations/jr.yaml"));
  assert.partialDeepStrictEqual(await runAction("describe", { file: target }, registry), expected);
  assert.deepEqual(await runAction("documentation", { files: [owner, target] }, registry), [
    { status: "unavailable" }, page,
  ]);
  const detail = await runAction("entry", { file: target, name: "read", kind: "action" }, registry);
  assert.partialDeepStrictEqual(detail, { name: "read", provider: "library", readOnly: true });
  assert(object(detail) && !("docs" in detail));
  assert(!existsSync(file("lib/business.mjs.loaded")));
  assert(!existsSync(file("lib/generate.mjs.loaded")));
});

test("点查按声明清单定位插件、动作、脚本和挂载节点，不沿调用目标或父组找文档", async t => {
  const { put } = await projectWorkspace(t);
  const page = await put("book/start.md", "book");
  const guide = await put("book/docs/guide.md", "guide");
  await put("docs/guide.md", "consumer");
  const module = await put("book/run.mjs", observedModule);
  const file = await put("book/jr.yaml", {
    name: "book", docs: "./start.md#入门",
    exports: {
      actions: { read: { module: "./run.mjs", docs: "./docs/guide.md#动作#参数" } },
      cli: {
        script: { module: "./run.mjs", docs: "./docs/guide.md" },
        group: { docs: "./docs/guide.md#分组", commands: {
          "open <file>": { call: "$read", alias: "o", docs: "./docs/guide.md#打开" },
          other: "$read", lost: { call: "$read", docs: "missing.md" },
        } },
      },
    },
  });
  const consumer = await put("jr.yaml", { plugins: { lib: "./book/jr.yaml" },
    exports: { cli: { app: { commands: { nested: "lib#cli/group" } } } } });
  const home = { status: "available", entry: page, link: page + "#入门" };
  assert.partialDeepStrictEqual(await queryEntries({ name: "book", from: "lib", kind: "plugin" }, consumer), { documentation: home });
  const docs = (section: string) => ({ status: "available", entry: guide, link: guide + "#" + section });
  assert.partialDeepStrictEqual(await queryEntries({ name: "read", kind: "action", from: "lib" }, consumer),
    { docs: docs("动作#参数") });
  const script = await entry({ file, name: "script" });
  assert(object(script));
  assert.deepEqual(script.docs, { status: "available", entry: guide });
  const show = (path: string) => queryEntries({ name: "app", path }, consumer);
  assert.partialDeepStrictEqual(await show("nested"), { docs: docs("分组") });
  assert.partialDeepStrictEqual(await show("nested o"), { docs: docs("打开") });
  const other = await show("nested other");
  assert(object(other) && !("docs" in other));
  assert.partialDeepStrictEqual(await show("nested lost"), { docs: { status: "unavailable" } });
  assert(!existsSync(module + ".loaded"));
});

test("简写组与显式组都能分派 docs 子命令，只有显式组的 docs 是阅读入口", async t => {
  const { put } = await projectWorkspace(t);
  const guide = await put("guide.md", "guide");
  const run = await put("run.mjs", 'export const inline = () => "inline", explicit = () => "explicit";');
  const file = await put("jr.yaml", { exports: { cli: {
    inline: { docs: "./run.mjs#inline" }, explicit: { docs: "./guide.md", commands: { docs: "./run.mjs#explicit" } },
  } } });
  assert.deepEqual(new Set((await references({ file })).map(({ field, path, kind }) => [field, path, kind])), new Set([
    ["/exports/cli/inline/docs", run, "module"], ["/exports/cli/explicit/commands/docs", run, "module"],
  ]));
  const commands = await listEntries(file);
  assert.deepEqual(commands.map(command => command.name).sort(), ["explicit", "inline"]);
  for (const command of commands) {
    assert(command.kind === "cli" && command.tree);
    const result = await runStructuredCommand(command, ["docs"], {});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, command.name);
  }
  const inline = await queryEntries({ name: "inline" }, file);
  assert(object(inline) && !("docs" in inline));
  assert.partialDeepStrictEqual(await queryEntries({ name: "explicit" }, file), { docs: { status: "available", entry: guide } });
});

test("仅点查才定位文档，非法相对路径、符号链接逃逸和伪造的包映射报错", async t => {
  const { put, file } = await projectWorkspace(t);
  for (const [docs, reason] of [[null, /docs.*非空字符串/], ["../page.md", /docs.*相对文件路径/]] as const) {
    const target = await put("lib/jr.yaml", { docs });
    await assert.rejects(documentation({ files: [target] }), reason);
  }
  await put("outside/page.md", "outside");
  await symlink(file("outside"), file("lib/escape"), "junction");
  const target = await put("lib/jr.yaml", { resources: ["page.md"], exports: {
    actions: { bad: { module: "./run.mjs", docs: "./escape/page.md" } },
    cli: { invalid: { call: "./run.mjs", docs: "./page.md", documentation: { status: "mapped", entry: "other.md" } } },
  } });
  const list = await queryEntries({}, target);
  assert(Array.isArray(list) && list.length === 2);
  const candidates = await search({ in: file("lib") });
  assert.deepEqual(candidates.map(row => row.name).sort(), ["bad", "invalid", "lib"]);
  await assert.rejects(entry({ file: target, name: "bad", kind: "action" }), /文档链接超出目录/);
  await assert.rejects(queryEntries({ name: "invalid", kind: "cli" }, target), /不在资源清单/);
});

test("制品按资源清单定位入口，区分未知、缺件和无效映射", async t => {
  const { put, file } = await projectWorkspace(t);
  const mapped = { status: "mapped", entry: "magpie/README.md" };
  await put("dist/magpie/README.md", "delivered");
  const root = file("dist");
  assert.deepEqual(await artifactDocumentation(root, undefined, ["magpie/README.md"]), { status: "unknown" });
  await assert.rejects(artifactDocumentation(root, mapped, ["unrelated.md"]), /资源清单/);
  assert.deepEqual(await artifactDocumentation(file("empty"), mapped, ["magpie/README.md"]), { status: "unavailable" });
});

test("文档元数据校验往返，不改变旧锁身份", () => {
  const data = { name: "reader", version: "1.0.0", exports: { cli: { read: "read.mjs" } },
    artifacts: { default: { "read.mjs": { url: "./read.mjs", sha256: "a".repeat(64) },
      "docs/start.md": { url: "./docs/start.md", sha256: "b".repeat(64) } } } };
  // 旧版写出的锁和缓存末级目录。不能让新写入器和读取器一起改变键序而仍通过。
  const old = { source: "/tmp/feed.yaml", name: "reader", version: "1.0.0",
    exports: { actions: {}, cli: data.exports.cli }, platform: "default", artifacts: data.artifacts.default, plugins: {} };
  const round = locked(JSON.stringify(Object.fromEntries(Object.entries(old).reverse())), "old lock");
  assert("source" in round);
  assert.equal(JSON.stringify(round), JSON.stringify(old));
  assert.equal(basename(directory(round)), "74fc4900e24654c7949d1ea56bb997c3f5c5b05234a12d08e2ec975533c0f82e");
  assert.equal(directory(releaseMetadata(data, old.source).pin), directory(round));
  const updated = releaseMetadata({ ...data, documentation: { status: "mapped", entry: "docs/start.md" } }, "/tmp/feed.yaml").pin;
  const restored = locked(JSON.stringify(updated), "new lock");
  assert("source" in restored);
  assert.deepEqual(restored.documentation, { status: "mapped", entry: "docs/start.md" });
  assert.throws(() => releaseMetadata({ ...data, documentation: { status: "mapped", entry: "missing.md" } }, "/tmp/feed.yaml"), /不在资源清单/);
  assert.throws(() => releaseMetadata({ ...data, documentation: { status: "mapped", entry: "../README.md" } }, "/tmp/feed.yaml"), /制品路径无效/);
});

test("锁内附加声明不能补写未选入口、重定向依赖或绕过制品检查", () => {
  const child = { source: "./child.yaml", name: "child", version: "1.0.0", platform: "default", plugins: {},
    exports: { cli: { read: "read.mjs" } }, artifacts: { "read.mjs": { url: "./read.mjs", sha256: "a".repeat(64) } } };
  const pin = { ...child, source: "./root.yaml", name: "root", plugins: { child } };
  const read = (manifestFields: object) => locked(JSON.stringify({ ...pin, manifestFields }), "jr.lock");
  // 同样的合法路径放在自定义数据里应保留，不能用它补写公开入口或覆盖依赖地址。
  const actions = { hidden: "read.mjs" }, ref = { module: "./other.yaml" };
  const data = { exports: { custom: { actions } }, plugins: { child: { config: ref } } };
  assert.partialDeepStrictEqual(read(data), { manifestFields: data });
  assert.throws(() => read({ exports: { actions } }), /manifestFields\.exports\.actions/);
  assert.throws(() => read({ defaultService: "missing" }), /manifestFields\.defaultService/);
  assert.throws(() => read({ artifacts: child.artifacts }), /manifestFields\.artifacts/);
  assert.throws(() => read({ plugins: { child: ref } }), /manifestFields\.plugins\.child\.module/);
  assert.throws(() => read({ plugins: { missing: {} } }), /manifestFields\.plugins\.missing/);
  assert.throws(() => read({ plugins: { child: null } }), /manifestFields\.plugins\.child/);
});
