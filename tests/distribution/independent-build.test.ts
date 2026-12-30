import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, rename } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { object } from "@just-run/contracts/values";
import { projectWorkspace } from "../support/workspace.ts";

test("构建普通脚本、静态资源和 Node 库不加载动作执行器或离线交付", async t => {
  const { file, put } = await projectWorkspace(t);
  // 延迟导入能避开加载检查，却不能解除安装时的依赖环。
  const manifest: unknown = JSON.parse(await readFile(new URL("../../plugins/build/package.json", import.meta.url), "utf8"));
  assert(object(manifest));
  const forbidden = ["delivery", "distribution", "service", "settings"];
  for (const name of forbidden) {
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
      assert(!Object.hasOwn(manifest[field] ?? {}, "@just-run/" + name), field + " 不应包含 " + name);
    }
  }
  // 同一个包也能处理作者请求和动态资源；仅选静态资源时不应加载它们的执行端。
  const paths = [...forbidden, "local", "execution"].map(name => new URL("../../plugins/" + name + "/", import.meta.url).href);
  const hooks = registerHooks({
    load(url, context, next) {
      if (paths.some(prefix => url.startsWith(prefix))) assert.fail("普通构建加载了 " + url);
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());

  const project = file("source");
  await put("source/package.json", { name: "letter-count", version: "1.0.0", type: "module", exports: "./count.ts" });
  await put("source/count.ts", "export const count = (s: string) => [...s].length;");
  const { buildLibrary } = await import("@just-run/build/library");
  // @ts-expect-error 新代码只接受 directory；来自 JS 的双键输入也必须拒绝。
  await assert.rejects(buildLibrary({ directory: project, project, out: file("library") }), /directory.*project/);
  const library = await buildLibrary({ directory: project, out: file("library") });

  const manifestFile = await put("source/jr.yaml", { resources: ["words.txt"], exports: { cli: { count: "./cli.ts" } } });
  await put("source/words.txt", "a🌲");
  await put("source/cli.ts", 'import { count } from "./count.ts"; console.log(count(process.argv[2]));');
  const { authorCommand } = await import("@just-run/build/author");
  const out = file("bin");
  assert.partialDeepStrictEqual(await authorCommand(manifestFile, "build", [out]), { target: "build", path: out });
  const { artifact } = await import("@just-run/build/artifact");
  await assert.rejects(artifact({ target: "bundle", jr: out, out: file("offline.mjs") }), /target/);

  await rename(project, file("retired"));
  const { count } = await import(pathToFileURL(join(file("library"), library.exports["."].import)).href);
  assert.equal(count("a🌲"), 2);
  assert.equal(await readFile(file("bin/words.txt"), "utf8"), "a🌲");
  assert.equal(execFileSync(process.execPath, [file("bin/count.mjs"), "a🌲"], { encoding: "utf8" }).trim(), "2");
});
