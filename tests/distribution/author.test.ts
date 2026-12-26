import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { authorCommand } from "../../plugins/build/author.ts";
import { publishFeed } from "../../plugins/build/release.ts";
import { parseArtifact } from "../../plugins/distribution/artifact.ts";
import { bundleCommand } from "../../plugins/distribution/commands.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("作者请求按声明取动作和命令；坏 CLI 引用只阻止需要完整清单的内置构建和发布", async t => {
  const { put, file } = await projectWorkspace(t);
  const directory = file("author");
  const source = {
    exports: { cli: { broken: { $ref: "#/missing" } } },
    plugins: { echo: { module: "./echo.mjs", slots: ["/invocation"], dev: true } },
    commands: "$/defs/tasks",
  };
  const tasks = { build: "./echo.yaml", publish: "./echo.yaml", bundle: "./echo.yaml" };
  const path = await put("author/jr.yaml", { ...source, defs: { tasks } });
  await put("author/echo.yaml", "run: {$echo: {invocation: {$input: {}}}}");
  await put("author/echo.mjs", "export default (input, ctx) => ctx.get(input.invocation);");
  const args = ["--author", "two words"];
  for (const name of ["build", "publish"]) {
    assert.deepEqual(await authorCommand(path, name, args), { file: path, args });
  }
  const result = await bundleCommand({ in: directory, out: "app", jr: "dist", config: "site.yaml" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { file: path, args: ["app", "--jr", "dist", "--in", directory, "--config", "site.yaml"] });

  await put("author/jr.yaml", { ...source, commands: {} });
  for (const name of ["build", "publish"]) await assert.rejects(authorCommand(path, name, []), /missing/);
  await put("author/jr.yaml", { ...source, commands: { build: false } });
  await assert.rejects(authorCommand(path, "build", []), /commands\.build/);
  await put("author/jr.yaml", { ...source, commands: [] });
  await assert.rejects(authorCommand(path, "build", []), /commands.*具名对象/);
});

test("构建、制包和离线交付只归一化目录输入，旧请求保持原样，拒绝并列字段", () => {
  for (const target of ["build", "pack", "bundle"]) {
    const options = target === "bundle" ? { target, out: "app.mjs", jr: "dist" } : { target };
    const legacy = Object.freeze({ ...options, project: "source" });
    const parsed = parseArtifact(legacy);
    assert.equal(parsed.directory, "source");
    assert(!Object.hasOwn(parsed, "project"));
    assert.deepEqual(parsed, parseArtifact({ ...options, directory: "source" }));
    assert.throws(() => parseArtifact({ ...legacy, directory: "source" }), /directory.*project/);
  }
});

test("作者适配动作按槽读取调用，旧项目仍可构建，新旧字段冲突时不取值", async t => {
  const { file, put } = await projectWorkspace(t);
  const builder = join(import.meta.dirname, "../../plugins/build/index.ts");
  const path = await put("author/jr.yaml", {
    name: "book", version: "1.0.0", description: "读书",
    commands: { build: "./build.yaml", publish: "./publish.yaml" },
    plugins: {
      pack: { module: builder + "#pack", slots: ["/project"], dev: true },
      release: { module: builder + "#release", slots: ["/invocation", "/project"], dev: true },
      fail: "./fail.mjs",
    },
    exports: { cli: { read: "./read.mjs" } },
  });
  await put("author/read.mjs", "console.log(42);");
  await put("author/fail.mjs", 'export default () => { throw new Error("不能执行"); };');
  const legacy = "run: {$pack: {project: {$input: {}}}}";
  const request = await put("author/build.yaml", legacy);
  const directory = file("author"), dir = file("dist"), feed = file("feed");
  assert.partialDeepStrictEqual(await authorCommand(path, "build", [dir]), { directory: dir });
  assert.equal(await readFile(request, "utf8"), legacy);
  await put("author/publish.yaml", "run: {$release: {invocation: {$fail: {}}, project: {$input: {}}}}");
  await assert.rejects(authorCommand(path, "publish", [dir, feed]), /invocation.*project/);
  await put("author/publish.yaml", "run: {$release: {invocation: {$input: {}}}}");
  assert.partialDeepStrictEqual(await authorCommand(path, "publish", [dir, feed]), { manifest: join(feed, "jr.yaml") });
  await assert.rejects(publishFeed({ directory, project: directory, dir, feed }), /directory.*project/);
  await assert.rejects(publishFeed({ project: directory, dir, feed }), /版本已存在/);
});
