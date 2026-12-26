import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rename } from "node:fs/promises";
import { test } from "node:test";
import { build } from "../../plugins/build/index.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

for (const standalone of [false, true]) {
  test((standalone ? "单文件" : "源码") + "命令只调用选中的函数；接到 $count 才求键和校验", async t => {
    const { file, put, home } = await projectWorkspace(t);
    await put("package.json", { private: true, type: "module" });
    const manifest = await put("book/jr.yaml", {
      name: "book", version: "1.0.0", defaultCli: "notes",
      plugins: { count: {
        module: "./text.mjs",
        schema: { type: "object", properties: { text: { type: "string", minLength: 1 } } },
        resultSchema: { type: "integer", minimum: 1 },
      } },
      exports: { cli: { notes: { commands: {
        "direct <text>": "./text.mjs", "read <text>": "./text.mjs#read", "checked <text>": "$count",
      } } } },
    });
    await put("book/text.mjs", `import { text } from "node:stream/consumers";
export function key({ text }) {
  if (text === "stop") throw Error("key called");
  return text;
}
export default ({ text }) => text.trim().length;
export async function read(input, ctx) {
  ctx.signal.throwIfAborted();
  const { command, commandDir, projectDir, cwd, stdin } = ctx.cli;
  return { input, same: ctx.input === input, action: ctx.action, command, commandDir, projectDir, cwd,
    body: await text(stdin()), callbacks: "call" in ctx || "get" in ctx };
}`);
    if (standalone) {
      await build({ file: manifest, args: [file("dist")] });
      await rename(file("book"), file("away"));
    }
    const cwd = file(standalone ? "dist" : "book");
    const name = standalone ? "notes" : "jr";
    function run(status: number, ...args: string[]) {
      const result = spawnSync(process.execPath, ["--no-global-search-paths", standalone ? "notes.mjs" : sourceLauncher, ...args], {
        cwd, encoding: "utf8", input: "from stdin", timeout: 15_000, windowsHide: true,
        env: { HOME: file("user"), USERPROFILE: file("user"), SystemRoot: process.env.SystemRoot,
          JR_HOME: home, JR_INVOKED_AS: name },
      });
      if (result.error) throw result.error;
      assert.equal(result.status, status, result.stderr);
      assert.equal(status ? result.stdout : result.stderr, "");
      return status ? result.stderr : result.stdout;
    }
    assert.equal(run(0, "direct", "stop"), "4\n");
    assert.equal(run(0, "direct", ""), "0\n");
    assert.deepEqual(JSON.parse(run(0, "read", "-")), {
      input: { text: "-" }, same: true, action: "notes", command: name + " read", cwd,
      ...(!standalone && { commandDir: cwd, projectDir: cwd }), body: "from stdin", callbacks: false,
    });
    assert.equal(run(0, "checked", "  yes  "), "3\n");
    assert.match(run(1, "checked", "stop"), /key called/);
    assert.match(run(1, "checked", ""), /schema/);
    assert.match(run(1, "checked", " "), /resultSchema/);
  });
}
