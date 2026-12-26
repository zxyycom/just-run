import assert from "node:assert/strict";
import fs, { mkdtemp, mkdir, readdir, realpath, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { version } from "../../plugins/build/version.ts";
import { maxDocumentBytes } from "../../plugins/dsl/request.ts";

async function workspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "jr-version-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function put(path: string, text: string) {
    const file = join(root, path);
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, text);
  }
  const read = (path: string) => readFile(join(root, path), "utf8");
  return { root, put, read };
}

test("默认核对显式范围，预览不写入；写回只改变选择的字段", async t => {
  const { root, put, read } = await workspace(t);
  const manifest = "name: demo\nversion: '1.2.3' # keep\nother: 1.2.3\n";
  const component = '{\n  "version": "1.2.3",\n  "other": "1.2.3"\n}\n';
  const plugin = '{\n  "version": "1.2.3",\n  "dependencies": {"lib": "1.2.3", "other": "1.2.3"}\n}\n';
  await put("jr.yaml", manifest); await put("lib/package.json", component); await put("plugin/package.json", plugin);
  const options = { directory: root, sameVersion: ["lib/package.json"], dependencies: { lib: ["plugin/package.json"] } };
  assert.deepEqual(await version(options), { version: "1.2.3" });
  assert.deepEqual(await version({ project: root }), { version: "1.2.3" });
  await assert.rejects(version({ ...options, project: root, version: "2.0.0", write: true }), /directory.*project/);
  assert.deepEqual(await version({ ...options, version: "2.0.0-rc.1" }), { version: "2.0.0-rc.1" });
  assert.equal(await read("jr.yaml"), manifest); assert.equal(await read("plugin/package.json"), plugin);
  await version({ ...options, version: "2.0.0-rc.1", write: true });
  assert.equal(await read("jr.yaml"), manifest.replace("'1.2.3'", "'2.0.0-rc.1'"));
  assert.equal(await read("lib/package.json"), component.replace('"version": "1.2.3"', '"version": "2.0.0-rc.1"'));
  assert.equal(await read("plugin/package.json"), plugin.replace('"lib": "1.2.3"', '"lib": "2.0.0-rc.1"'));
  assert.deepEqual(await version(options), { version: "2.0.0-rc.1" });
});

test("package 引用和同版清单引用解析到各自的 package.json", async t => {
  const { root, put, read } = await workspace(t);
  await put("jr.yaml", "version: ./package.json#/version\n");
  await put("package.json", '{"version":"1.0.0"}\n');
  await put("child/jr.yaml", 'version: "./package.json#/version"\n');
  await put("child/package.json", '{"version":"0.9.0","dependencies":{"lib":"^0.9.0"}}\n');
  const selection = {
    directory: root, sameVersion: ["child/jr.yaml", "./child/package.json"],
    dependencies: { lib: ["child/package.json"] },
  };
  await assert.rejects(version(selection), /child.*版本漂移/);
  await version({ ...selection, version: "1.1.0", write: true });
  assert.equal(await read("jr.yaml"), "version: ./package.json#/version\n");
  assert.equal(await read("child/jr.yaml"), 'version: "./package.json#/version"\n');
  assert.equal(await read("package.json"), '{"version":"1.1.0"}\n');
  assert.equal(await read("child/package.json"), '{"version":"1.1.0","dependencies":{"lib":"1.1.0"}}\n');
  assert.deepEqual(await version(selection), { version: "1.1.0" });
});

test("引用式清单也要先验证版本标量，不能据此改写包版本", async t => {
  const { root, put, read } = await workspace(t);
  const pkg = '{"version":"1.0.0"}\n';
  await put("package.json", pkg);
  for (const value of ["&v ./package.json#/version", ">-\n  ./package.json#/version", "!!str 1.0.0"]) {
    const manifest = "version: " + value + "\n";
    await put("jr.yaml", manifest);
    await assert.rejects(version({ directory: root, version: "2.0.0", write: true }), /锚点|多行|标签/);
    assert.equal(await read("jr.yaml"), manifest);
    assert.equal(await read("package.json"), pkg);
  }
});

test("无效 UTF-8 不得在写回时被替换字符覆盖", async t => {
  const { root } = await workspace(t);
  const file = join(root, "jr.yaml");
  const source = Buffer.from("version: 1.0.0\n# \xff\n", "latin1");
  await writeFile(file, source);
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true }), /UTF-8/);
  assert.deepEqual(await readFile(file), source);
});

test("精确核对包含构建标识；同名依赖各表均更新，不改同值字段或独立版本", async t => {
  const { root, put, read } = await workspace(t);
  await put("jr.yaml", "version: 1.0.0+trial.1\n");
  const groups = ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"];
  const tables = Object.fromEntries(groups.map(group => [group, { "@a/lib": "1.0.0+trial.1", "@b/lib": "1.0.0+trial.1" }]));
  tables.devDependencies["@a/lib"] = "1.0.0+trial.2";
  await put("package.json", JSON.stringify({ version: "0.5.0", ...tables }));
  const input = { directory: root, dependencies: { "@a/lib": ["package.json"] } };
  await assert.rejects(version(input), /devDependencies.*版本漂移/);
  await version({ ...input, version: "1.0.0+trial.3", write: true });
  const delivered = JSON.parse(await read("package.json"));
  assert.equal(delivered.version, "0.5.0");
  for (const group of groups) {
    assert.deepEqual(delivered[group], { "@a/lib": "1.0.0+trial.3", "@b/lib": "1.0.0+trial.1" });
  }
});

test("漂移、缺失依赖、无效输入及文件错误在写入之前失败", async t => {
  const { root, put, read } = await workspace(t);
  await put("jr.yaml", "version: 1.0.0\n");
  await put("other/package.json", '{"version":"1.0.1", "dependencies":{"lib":"^1.0.0"}}\n');
  await assert.rejects(version({ directory: root, sameVersion: ["other/package.json"] }), /版本漂移/);
  await assert.rejects(version({ directory: root, dependencies: { lib: ["other/package.json"] } }), /版本漂移/);
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true, dependencies: { missing: ["other/package.json"] } }), /未声明依赖/);
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true, sameVersion: ["missing/package.json"] }), /missing.*不存在/);
  await assert.rejects(version({ directory: root, write: true }), /必须指定/);
  await assert.rejects(version({ directory: root, version: "^2.0.0" }), /精确/);
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true, dependencies: new Map() }), /dependencies/);
  assert.equal(await read("jr.yaml"), "version: 1.0.0\n");
  assert.equal(await read("other/package.json"), '{"version":"1.0.1", "dependencies":{"lib":"^1.0.0"}}\n');
});

test("依赖值必须是非空单行字符串，预查失败不替换其他目标", async t => {
  const { root, put, read } = await workspace(t);
  await put("jr.yaml", "version: 1.0.0\n");
  for (const lib of [" ", "1.0.0\n2.0.0"]) {
    const pkg = JSON.stringify({ dependencies: { lib } });
    await put("package.json", pkg);
    await assert.rejects(version({ directory: root, version: "2.0.0", write: true, dependencies: { lib: ["package.json"] } }),
      /dependencies.lib.*(非空|多行)/);
    assert.equal(await read("jr.yaml"), "version: 1.0.0\n");
    assert.equal(await read("package.json"), pkg);
  }
});

test("拒绝越界、符号链接和重复键", async t => {
  const { root, put } = await workspace(t);
  await put("jr.yaml", "version: 1.0.0\n");
  await put("bad/package.json", '{"version":"1.0.0", "version":"1.0.0"}');
  await put("good/package.json", '{"version":"1.0.0"}');
  await symlink(join(root, "good"), join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  const write = (path: string) => version({ directory: root, sameVersion: [path], version: "2.0.0", write: true });
  await assert.rejects(write("../package.json"), /路径越界/);
  await assert.rejects(write("link/package.json"), /普通目录/);
  await put("good/jr.yaml", "version: 1.0.0\n");
  await assert.rejects(version({ directory: join(root, "link"), version: "2.0.0", write: true }), /普通目录/);
  await assert.rejects(write("bad/package.json"), /重复键/);
  assert.equal(await readFile(join(root, "jr.yaml"), "utf8"), "version: 1.0.0\n");
});

test("保留 JSON 转义以外的内容，拒绝 Windows 路径", async t => {
  const { root, put, read } = await workspace(t);
  await put("jr.yaml", 'version: "1.0.0" # 注释\n');
  await put("child/package.json", '{"version":"1.0.\\u0030","note":"\\u4e2d"}\n');
  await version({ directory: root, sameVersion: ["./child/package.json"], version: "2.0.0", write: true });
  assert.equal(await read("child/package.json"), '{"version":"2.0.0","note":"\\u4e2d"}\n');
  assert.equal(await read("jr.yaml"), 'version: "2.0.0" # 注释\n');
  for (const path of ["C:/outside/package.json", "C:package.json", "\\\\server\\share\\package.json"]) {
    await assert.rejects(version({ directory: root, sameVersion: [path] }), /路径/);
  }
});

test("预览和写回都拒绝替换后无法再读取的清单", async t => {
  const { root, put, read } = await workspace(t);
  const pkg = '{"version":"1.0.0"}'.padEnd(maxDocumentBytes);
  await put("jr.yaml", "version: 1.0.0\n");
  await put("package.json", pkg);
  const input = { directory: root, sameVersion: ["package.json"], version: "1.0.0+trial" };
  await assert.rejects(version(input), /package.json.*超过/);
  await assert.rejects(version({ ...input, write: true }), /package.json.*超过/);
  assert.equal(await read("jr.yaml"), "version: 1.0.0\n");
  assert.equal(await read("package.json"), pkg);
});

test("多文件替换中途失败，恢复已写文件；回滚失败时保留原文备份", async t => {
  for (const failRollback of [false, true]) {
    const { root, put, read } = await workspace(t);
    const project = await realpath(root);
    const manifest = "version: 1.0.0 # keep\n";
    const pkg = '{"version":"1.0.0"}';
    await put("jr.yaml", manifest);
    await put("package.json", pkg);
    const rename = fs.rename;
    let interrupted = false;
    const stub = t.mock.method(fs, "rename", async (from: string, to: string) => {
      if (to === join(project, "package.json")) {
        assert.equal(await read("jr.yaml"), "version: 2.0.0 # keep\n");
        interrupted = true;
        throw new Error("停止替换");
      }
      if (interrupted && failRollback) throw new Error("恢复失败");
      await rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(version({ directory: project, version: "2.0.0", sameVersion: ["package.json"], write: true }),
        failRollback ? /回滚/ : /停止替换/);
    } finally {
      stub.mock.restore();
      syncBuiltinESMExports();
    }
    assert(interrupted);
    assert.equal(await read("package.json"), pkg);
    const remaining = (await readdir(root)).filter(name => !["jr.yaml", "package.json"].includes(name));
    assert.equal(remaining.length, failRollback ? 1 : 0);
    assert.equal(await read(failRollback ? remaining[0] : "jr.yaml"), manifest);
  }
});
