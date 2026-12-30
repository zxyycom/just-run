import assert from "node:assert/strict";
import fs, { readdir, realpath, readFile, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { version } from "../../plugins/build/version.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("默认核对显式范围，预览不写入；写回只改变选择的字段", async t => {
  const { path: root, put, file } = await projectWorkspace(t);
  const manifest = "name: demo\nversion: '1.2.3' # keep\nother: 1.2.3\n";
  const component = '{\n  "version": "1.2.\\u0033",\n  "other": "1.2.3", "note": "\\u4e2d"\n}\n';
  const plugin = '{\n  "version": "1.2.3",\n  "dependencies": {"lib": "1.2.3", "other": "1.2.3"}\n}\n';
  await put("jr.yaml", manifest);
  await put("lib/package.json", component);
  await put("plugin/package.json", plugin);
  const options = { directory: root, sameVersion: ["lib/package.json"], dependencies: { lib: ["plugin/package.json"] } };
  assert.deepEqual(await version(options), { version: "1.2.3" });
  assert.deepEqual(await version({ project: root }), { version: "1.2.3" });
  await assert.rejects(version({ ...options, project: root, version: "2.0.0", write: true }), /directory.*project/);
  assert.deepEqual(await version({ ...options, version: "2.0.0-rc.1" }), { version: "2.0.0-rc.1" });
  assert.equal(await readFile(file("jr.yaml"), "utf8"), manifest);
  assert.equal(await readFile(file("lib/package.json"), "utf8"), component);
  assert.equal(await readFile(file("plugin/package.json"), "utf8"), plugin);
  await version({ ...options, version: "2.0.0-rc.1", write: true });
  assert.equal(await readFile(file("jr.yaml"), "utf8"), manifest.replace("'1.2.3'", "'2.0.0-rc.1'"));
  assert.equal(await readFile(file("lib/package.json"), "utf8"), component.replace("1.2.\\u0033", "2.0.0-rc.1"));
  assert.equal(await readFile(file("plugin/package.json"), "utf8"), plugin.replace('"lib": "1.2.3"', '"lib": "2.0.0-rc.1"'));
});

test("package 引用和同版清单引用解析到各自的 package.json", async t => {
  const { path: root, put, file } = await projectWorkspace(t);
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
  assert.equal(await readFile(file("jr.yaml"), "utf8"), "version: ./package.json#/version\n");
  assert.equal(await readFile(file("child/jr.yaml"), "utf8"), 'version: "./package.json#/version"\n');
  assert.equal(await readFile(file("package.json"), "utf8"), '{"version":"1.1.0"}\n');
  assert.equal(await readFile(file("child/package.json"), "utf8"), '{"version":"1.1.0","dependencies":{"lib":"1.1.0"}}\n');
  assert.deepEqual(await version(selection), { version: "1.1.0" });
});

test("无效 UTF-8 不得在写回时被替换字符覆盖", async t => {
  const { path: root } = await projectWorkspace(t);
  const file = join(root, "jr.yaml");
  const source = Buffer.from("version: 1.0.0\n# \xff\n", "latin1");
  await writeFile(file, source);
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true }), /UTF-8/);
  assert.deepEqual(await readFile(file), source);
});

test("精确核对包含构建标识；同名依赖各表均更新，不改同值字段或独立版本", async t => {
  const { path: root, put, file } = await projectWorkspace(t);
  await put("jr.yaml", "version: 1.0.0+trial.1\n");
  const groups = ["dependencies", "optionalDependencies", "peerDependencies", "devDependencies"];
  const tables = Object.fromEntries(groups.map(group => [group, { "@a/lib": "1.0.0+trial.1", "@b/lib": "1.0.0+trial.1" }]));
  tables.devDependencies["@a/lib"] = "1.0.0+trial.2";
  await put("package.json", { version: "0.5.0", ...tables });
  const input = { directory: root, dependencies: { "@a/lib": ["package.json"] } };
  await assert.rejects(version(input), /devDependencies.*版本漂移/);
  await version({ ...input, version: "1.0.0+trial.3", write: true });
  const expected = Object.fromEntries(groups.map(group => [group, { "@a/lib": "1.0.0+trial.3", "@b/lib": "1.0.0+trial.1" }]));
  assert.deepEqual(JSON.parse(await readFile(file("package.json"), "utf8")), { version: "0.5.0", ...expected });
});

test("找不到所选依赖或文件时不能先写根版本", async t => {
  const { path: root, put, file } = await projectWorkspace(t);
  await put("jr.yaml", "version: 1.0.0\n");
  await put("other/package.json", '{"version":"1.0.1", "dependencies":{"lib":"^1.0.0"}}\n');
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true, dependencies: { missing: ["other/package.json"] } }), /未声明依赖/);
  await assert.rejects(version({ directory: root, version: "2.0.0", write: true, sameVersion: ["missing/package.json"] }), /missing.*不存在/);
  await assert.rejects(version({ directory: root, write: true }), /必须指定/);
  await assert.rejects(version({ directory: root, version: "^2.0.0" }), /精确/);
  assert.equal(await readFile(file("jr.yaml"), "utf8"), "version: 1.0.0\n");
  assert.equal(await readFile(file("other/package.json"), "utf8"), '{"version":"1.0.1", "dependencies":{"lib":"^1.0.0"}}\n');
});

test("拒绝越界、符号链接和重复键", async t => {
  const { path: root, put, file } = await projectWorkspace(t);
  await put("jr.yaml", "version: 1.0.0\n");
  await put("bad/package.json", '{"version":"1.0.0", "version":"1.0.0"}');
  await put("good/package.json", '{"version":"1.0.0"}');
  await symlink(file("good"), file("link"), "junction");
  const write = (path: string) => version({ directory: root, sameVersion: [path], version: "2.0.0", write: true });
  for (const path of ["../package.json", "C:package.json", "\\\\server\\share\\package.json"]) {
    await assert.rejects(write(path), /路径越界/);
  }
  await assert.rejects(write("link/package.json"), /普通目录/);
  const child = "version: 1.0.0\n";
  await put("good/jr.yaml", child);
  await assert.rejects(version({ directory: file("link"), version: "2.0.0", write: true }), /普通目录/);
  await assert.rejects(write("bad/package.json"), /重复键/);
  assert.equal(await readFile(file("good/jr.yaml"), "utf8"), child);
  assert.equal(await readFile(file("good/package.json"), "utf8"), '{"version":"1.0.0"}');
  assert.equal(await readFile(file("jr.yaml"), "utf8"), "version: 1.0.0\n");
});

test("多文件替换中途失败，恢复已写文件；回滚失败时保留原文备份", async t => {
  const { path: root, put, file } = await projectWorkspace(t);
  const project = await realpath(root);
  const manifest = "version: 1.0.0 # keep\n";
  const pkg = '{"version":"1.0.0"}';
  await put("jr.yaml", manifest);
  await put("package.json", pkg);
  const rename = fs.rename;
  for (const failRollback of [false, true]) {
    let interrupted = false;
    const stub = t.mock.method(fs, "rename", async (from: string, to: string) => {
      if (to === join(project, "package.json")) {
        assert.equal(await readFile(file("jr.yaml"), "utf8"), "version: 2.0.0 # keep\n");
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
    assert.equal(await readFile(file("package.json"), "utf8"), pkg);
    const remaining = (await readdir(root)).filter(name => !["jr.yaml", "package.json"].includes(name));
    assert.equal(remaining.length, failRollback ? 1 : 0);
    assert.equal(await readFile(file(failRollback ? remaining[0] : "jr.yaml"), "utf8"), manifest);
  }
});
