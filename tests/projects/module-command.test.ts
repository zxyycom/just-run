import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rename } from "node:fs/promises";
import { test } from "node:test";
import { build } from "../../plugins/build/index.ts";
import { sourceLauncher } from "../support/launcher.ts";
import { projectWorkspace } from "../support/workspace.ts";

test("没有默认命令的清单也能在缺少执行器时分派普通模块", async t => {
  const { file, home, put, path } = await projectWorkspace(t);
  await put("jr.yaml", { exports: { cli: { greet: { call: "./greet.mjs" } } } });
  await put("greet.mjs", 'export default () => "hello";');
  await put("guard.mjs", `import { registerHooks } from "node:module";
registerHooks({ resolve(spec, context, next) {
  if (spec === "@just-run/execution" || spec.startsWith("@just-run/execution/")) {
    console.error("不应解析", spec);
    throw Error(spec);
  }
  return next(spec, context);
} });`);
  const result = spawnSync(process.execPath, ["--import", "./guard.mjs", sourceLauncher, "greet"], {
    cwd: path, encoding: "utf8", timeout: 15_000, windowsHide: true,
    env: { HOME: file("user"), USERPROFILE: file("user"), SystemRoot: process.env.SystemRoot, JR_HOME: home, JR_INVOKED_AS: "jr" },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.trim(), "hello");
});

for (const standalone of [false, true]) {
  test((standalone ? "单文件" : "源码") + "命令读取标准输入；接到 $count 才求键", async t => {
    const { file, put, home } = await projectWorkspace(t);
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
  const { command, commandDir, consumerDir, cwd, stdin } = ctx.cli;
  return { input, contextInput: ctx.input, action: ctx.action, command, commandDir, consumerDir, cwd,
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
    assert.match(run(1, "checked", "stop"), /key called/);
    assert.deepEqual(JSON.parse(run(0, "read", "-")), {
      input: { text: "-" }, contextInput: { text: "-" }, action: "notes", command: name + " read", cwd,
      ...(!standalone && { commandDir: cwd, consumerDir: cwd }), body: "from stdin", callbacks: false,
    });
    if (standalone) {
      assert.equal(run(0, "direct", ""), "0\n");
      assert.equal(run(0, "checked", "  yes  "), "3\n");
      assert.match(run(1, "checked", ""), /#\/text.*schema/);
      assert.match(run(1, "checked", " "), /resultSchema/);
    }
  });
}
