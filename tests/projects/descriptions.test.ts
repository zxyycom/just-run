import assert from "node:assert/strict";
import { basename, join } from "node:path";
import { test } from "node:test";
import { artifactDocumentation, describe } from "../../plugins/declarations/inspect.ts";
import { queryDependencies } from "../../plugins/manager/discovery.ts";
import { locked, releaseMetadata } from "../../plugins/sources/release.ts";
import { directory } from "../../plugins/sources/cache.ts";
import { listEntries } from "../../plugins/declarations/discovery.ts";
import { loadActions } from "../../plugins/local/requests.ts";
import { runAction } from "../../plugins/cli/target.ts";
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
  for (const mixed of [
    { ...legacy, provider: "editor" },
    { ...legacy, entries: { peek: { ...legacy.entries.peek, provider: "book" } } },
    { ...legacy, binding: { ...legacy.binding, provider: "text" } },
  ]) {
    const file = await fixture("mixed.mjs", mixed);
    await assert.rejects(readDescription(file, "peek", []), /公开描述损坏/);
  }
});

test("声明动作与不同挂载的管理查询共享选中项目描述，不加载业务或生成器", async t => {
  const { put, file } = await projectWorkspace(t);
  const target = await put("lib/jr.yaml", {
    name: "library", version: "1.2.0", resources: { call: "./generate.mjs" },
    exports: { actions: { read: { module: "./business.mjs", readOnly: true } } },
  });
  await put("lib/README.md", "# Library\n");
  await put("lib/business.mjs", 'throw new Error("business loaded");');
  await put("lib/generate.mjs", 'throw new Error("generator loaded");');
  const owner = await put("jr.yaml", { plugins: { one: "./lib/jr.yaml", two: "./lib/jr.yaml" } });
  const direct = await describe({ file: target });
  assert.deepEqual(direct.documentation, { status: "available", entry: file("lib/README.md") });
  assert.deepEqual(direct.entries.map(e => e.name), ["read"]);
  for (const name of ["one", "two"]) {
    const result = await queryDependencies({ alias: name }, owner);
    assert.partialDeepStrictEqual(result, { documentation: direct.documentation, entries: direct.entries });
  }
  await assert.rejects(describe({ file: "jr.yaml" }), /绝对路径/);
  const own = await listEntries(join(process.cwd(), "plugins/declarations/jr.yaml"));
  assert(own.some(entry => entry.name === "describe" && entry.kind === "action"));
  const registry = (await loadActions(join(process.cwd(), "plugins/declarations/jr.yaml"))).registry;
  const action = await runAction("describe", { file: target }, registry);
  assert.deepEqual(action, direct);
  assert.deepEqual(await runAction("documentation", { files: [owner, target] }, registry), [
    { status: "unavailable" }, direct.documentation,
  ]);
  const detail = await runAction("entry", { file: target, name: "read", kind: "action" }, registry);
  assert.partialDeepStrictEqual(detail, { name: "read", provider: "library", readOnly: true });
});

test("制品按资源清单定位入口，区分未知、缺件和无效映射", async t => {
  const { put, file } = await projectWorkspace(t);
  const mapped = { status: "mapped", entry: "magpie/README.md" };
  await put("dist/magpie/README.md", "delivered");
  const root = file("dist");
  assert.deepEqual(await artifactDocumentation(root, mapped, ["magpie/README.md"]),
    { status: "available", entry: file("dist/magpie/README.md") });
  assert.deepEqual(await artifactDocumentation(root, undefined, ["magpie/README.md"]), { status: "unknown" });
  const delivered = await put("dist/jr.yaml", { resources: ["magpie/README.md"], documentation: mapped, exports: { actions: { read: "./missing.mjs" } } });
  assert.deepEqual((await describe({ file: delivered })).documentation, { status: "available", entry: file("dist/magpie/README.md") });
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
  assert.equal(JSON.stringify(restored), JSON.stringify(updated));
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
  for (const manifestFields of [
    { exports: { actions } }, { defaultService: "missing" }, { artifacts: child.artifacts },
    { plugins: { child: ref } }, { plugins: { missing: {} } }, { plugins: { child: null } },
  ]) {
    assert.throws(() => read(manifestFields), /manifestFields/);
  }
});
