import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { object } from "../../plugins/contracts/model.ts";
import { createSettings } from "../../plugins/settings/index.ts";
import { readRequests } from "../../plugins/settings/requests.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("请求预检只读取同级声明，保留原始请求，不运行或展开动作输入", async t => {
  const { put, file } = await projectWorkspace(t);
  const staticFile = file("settings.yaml");
  assert.deepEqual(readRequests(staticFile), []);
  const request = await put("settings.jr/a.yaml", `provides: [quality]
defs: {base: {quality: 80}}
run:
  $policy:
    $merge: [{$ref: '#/defs/base'}, {schedule: {tasks: [1], $ref: '#/unexpanded'}}]
`);
  await put("settings.jr/ignored.txt", "invalid: [");
  await put("settings.jr/subdir/ignored.yaml", "invalid: [");
  assert.deepEqual(readRequests(staticFile), [
    { file: request, provides: ["quality"], load: "first", request: {
      defs: { base: { quality: 80 } },
      run: { $policy: { $merge: [{ $ref: "#/defs/base" }, { schedule: { tasks: [1], $ref: "#/unexpanded" } }] } },
    } },
  ]);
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
    [valid + "\nother: 1", /other/],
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

test("外部取值函数不能修改 first 的请求身份或已验收的结果，非 JSON 不缓存", async t => {
  const { put, home, path } = await projectWorkspace(t);
  await put("home/.config/jr/settings/image/settings.jr/value.yaml", "provides: [data]\nrun: {$get: {}}");
  const result = { data: { count: 1 } };
  let calls = 0;
  const settings = createSettings({ id: "image", fields: { data: {} } }, { home, cwd: path, env: {} }, async request => {
    if (++calls === 1) return { data: NaN };
    request.run = null;
    return result;
  });
  await assert.rejects(settings.resolve(), /JSON/);
  assert.deepEqual((await settings.resolve()).values, { data: { count: 1 } });
  result.data.count++;
  assert.deepEqual((await settings.resolve()).values, { data: { count: 1 } });
  assert.equal(calls, 2);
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

test("仅受信读取加载动作和展开请求；管理命令区分未完成、完整有效和完整无效", async t => {
  const { put, file, home } = await projectWorkspace(t);
  const declaration = { id: "fixture", schema: {
    type: "object", required: ["quality"], properties: { quality: { type: "integer" }, format: { default: "webp", type: "string" } },
  } };
  await put("provider/jr.yaml", { settings: declaration, exports: { actions: {
    compute: { module: "./compute.mjs", opaque: ["/business"] },
  } } });
  await put("home/jr.yaml", { plugins: { policy: "../provider/jr.yaml" } });
  const loaded = file("loaded");
  await put("provider/compute.mjs", `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(loaded)}, "");
export default ({image, business}) => ({ quality: image.width + image.height + business.tasks[0] });
`);
  function cli(command: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [sourceLauncher, "settings", command, "fixture", "--in", file("provider"), ...args], {
      cwd: file("."), encoding: "utf8", timeout: 15_000, windowsHide: true,
      env: { JR_INVOKED_AS: "global-jr", JR_HOME: home, HOME: file("user"), USERPROFILE: file("user"), SystemRoot: process.env.SystemRoot },
    });
    if (result.error) throw result.error;
    return result;
  }
  function output(command: string, ...args: string[]): unknown {
    const { status, stderr, stdout } = cli(command, ...args);
    assert.equal(status, 0, stderr);
    assert.equal(stderr, "");
    return JSON.parse(stdout);
  }
  function rejects(command: string, reason: RegExp) {
    const { status, stderr, stdout } = cli(command);
    assert.notEqual(status, 0, command);
    assert.equal(stdout, "");
    assert.match(stderr, reason);
  }

  // 没有待取请求也不能直接返回静态快照：必填值缺失时要走完整校验。
  for (const command of ["get", "explain"]) rejects(command, /quality/);

  const base = "user/.config/jr/settings/fixture/settings";
  const yaml = await put(base + ".yaml", "{}");
  const request = await put(base + ".jr/a.yaml", `provides: [quality]
load: each
defs:
  base: {image: {width: 40, height: 30}}
run:
  $policy.compute:
    $merge:
      - {$ref: '#/defs/base'}
      - image: {width: 60}
        business: {tasks: [2], $ref: '#/opaque-business-data'}
`);
  const pending = [{ file: request, provides: ["quality"], load: "each" }];
  assert.deepEqual(output("explain"), { values: { format: "webp" }, sources: { format: "default" }, requests: pending });
  assert.deepEqual(output("check"), { ok: false, requests: pending });
  assert.deepEqual(output("check", "--scope", "user"), { ok: false, scope: "user", file: yaml, requests: pending });
  rejects("get", /explain/);
  assert(!existsSync(loaded));

  await put(base + ".yaml", "quality: 75\n");
  const values = { quality: 75, format: "webp" };
  assert.deepEqual(output("get"), values);
  assert.deepEqual(output("explain"), { values, sources: { quality: "user", format: "default" } });
  assert.deepEqual(output("check"), { ok: true });
  assert(!existsSync(loaded));

  await put(base + ".yaml", "{}");
  const settings = createSettings(declaration, { home: file("user"), jrHome: home, cwd: file("."), env: {} });
  // 60 覆盖 40，30 从 defs 保留，声明为 opaque 的业务数据不展开。
  assert.deepEqual((await settings.resolve()).values, { quality: 92, format: "webp" });
  assert(existsSync(loaded));
});
