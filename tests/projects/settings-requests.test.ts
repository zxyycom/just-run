import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { object } from "../../plugins/contracts/model.ts";
import { createSettings } from "../../plugins/settings/index.ts";
import { readRequests } from "../../plugins/settings/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("预检只读同级 YAML，原样交出未展开的请求", async t => {
  const { put, file } = await projectWorkspace(t);
  const settings = file("settings.yaml");
  const request = { defs: { base: 80 }, run: { $policy: { $ref: "#/missing" } } };
  const source = await put("settings.jr/a.yaml", { provides: ["quality"], ...request });
  await put("settings.jr/ignored.txt", "invalid: [");
  await put("settings.jr/subdir/ignored.yaml", "invalid: [");
  assert.deepEqual(readRequests(settings), [{ file: source, provides: ["quality"], load: "first", request }]);
});

test("请求预检拒绝非法元数据、批处理和根引用绕过", async t => {
  const { put, file } = await projectWorkspace(t);
  const staticFile = file("settings.yaml");
  const run = "run: {$x: {}}";
  const valid = "provides: [x]\n" + run;
  const invalid = [
    [run, /provides/],
    ["provides: []\n" + run, /provides/],
    ["provides: [x, x]\n" + run, /provides.*重复/],
    [valid + "\nload: always", /load/],
    ["provides: [x]", /\/run/],
    [valid + "\ndefs: []", /\/defs/],
    ["provides: [x]\ntasks: [{id: a, run: {$x: {}}}]", /tasks/],
    [valid + "\nschedule: {}", /schedule/],
    ["provides: [x]\ndefs: {r: {$x: {}}}\nrun: {$ref: '#/defs/r'}", /\/run.*\$ref/],
    ["provides: [x]\nrun: {$x: {}, $y: {}}", /\/run/],
    [valid + "\nprovides: [y]", /重复键/],
  ] as const;
  for (const [content, reason] of invalid) {
    const path = await put("settings.jr/a.yaml", content);
    assert.throws(() => readRequests(staticFile), error =>
      error instanceof Error && error.message.startsWith(path) && reason.test(error.message), content);
  }
  await put("settings.jr/a.yaml", valid);
  await put("settings.jr/b.yaml", valid);
  assert.throws(() => readRequests(staticFile), /provides.*重复/);
});

test("同级 .yaml 必须是普通 UTF-8 文件且不超过 1 MiB", async t => {
  const { file, put } = await projectWorkspace(t);
  const read = () => readRequests(file("settings.yaml"));
  const request = await put("settings.jr/a.yaml", "provides: [x]\nrun: {$x: {}}\n# " + "x".repeat(1024 * 1024));
  assert.throws(read, /大小限制/);
  // 无效字节放在注释中，若读取时悄悄替换成 U+FFFD，YAML 仍可通过。
  writeFileSync(request, Buffer.concat([Buffer.from("provides: [x]\nrun: {$x: {}}\n# "), Buffer.from([0xff])]));
  assert.throws(read, /UTF-8/);
  await put("settings.jr/a.yaml", "provides: [x]\nrun: {$x: {}}");
  mkdirSync(file("settings.jr/b.yaml"));
  assert.throws(read, /普通文件/);
});

test("请求目录和请求文件都不能是符号链接", async t => {
  if (process.platform === "win32") return t.skip("符号链接需要额外权限");
  const { file, put } = await projectWorkspace(t);
  await put("target/a.yaml", "provides: [x]\nrun: {$x: {}}\n");
  symlinkSync(file("target"), file("settings.jr"));
  assert.throws(() => readRequests(file("settings.yaml")), /普通目录/);
  mkdirSync(file("other.jr"));
  symlinkSync(file("target/a.yaml"), file("other.jr/a.yaml"));
  assert.throws(() => readRequests(file("other.yaml")), /普通文件/);
});

test("first 只缓存通过字段校验的 JSON，执行端不能改写请求或已验收的结果", async t => {
  const { put, home, path } = await projectWorkspace(t);
  await put("home/.config/jr/settings/image/settings.jr/value.yaml", "provides: [data]\nrun: {$get: {}}");
  const result = { data: { count: 1 } };
  const declaration = { id: "image", fields: { data: { type: "object" } } };
  let calls = 0;
  const settings = createSettings(declaration, { home, cwd: path, env: {} }, async request => {
    if (++calls === 1) return { data: NaN };
    if (calls === 2) return { data: "wrong" };
    request.run = null;
    return result;
  });
  await assert.rejects(settings.resolve(), /JSON/);
  await assert.rejects(settings.resolve(), /data.*type/);
  assert.deepEqual((await settings.resolve()).values, { data: { count: 1 } });
  result.data.count++;
  assert.deepEqual((await settings.resolve()).values, { data: { count: 1 } });
  assert.equal(calls, 3);
});

for (const pause of ["高层", "低层"]) {
  test("改写低层 first 后，等待" + pause + "的旧读取不能替换新版缓存", { timeout: 5_000 }, async t => {
    const { put, home, file, path } = await projectWorkspace(t);
    const context = { home, cwd: path, jrHome: file("global"), env: {} };
    const write = (value: number) => put("global/settings/image/settings.jr/value.yaml",
      { provides: ["quality"], run: { $value: { quality: value } } });
    await write(80);
    await put("home/.config/jr/settings/image/settings.jr/user.yaml", "provides: [quality]\nload: each\nrun: {$user: {}}");
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: unknown[] = [];
    let users = 0;
    const settings = createSettings({ id: "image", fields: { quality: 0 } }, context, async ({ run }) => {
      assert(object(run));
      const user = Object.hasOwn(run, "$user");
      if (user) users++;
      else calls.push(run.$value);
      if (users === 1 && pause === (user ? "高层" : "低层")) {
        started.resolve();
        await release.promise;
      }
      return user ? {} : run.$value;
    });
    const old = settings.resolve();
    try {
      await Promise.race([started.promise, old.then(() => assert.fail("未到暂停点"))]);
      await write(85);
      assert.equal((await settings.resolve()).values.quality, 85);
    } finally {
      release.resolve();
      assert.equal((await old).values.quality, 80);
    }
    assert.equal((await settings.resolve()).values.quality, 85);
    assert.equal(users, 3);
    assert.deepEqual(calls, (pause === "高层" ? [85, 80] : [80, 85]).map(quality => ({ quality })));
  });
}
