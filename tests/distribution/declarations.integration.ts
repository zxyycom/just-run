// 在 Just Run 仓根目录运行：node tests/distribution/declarations.integration.ts
import { sourceLauncher as cli } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtempDisposable, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { object } from "../../plugins/contracts/model.ts";

const text = { type: "string" };
const callbacks = { "/upload": { schema: text, resultSchema: text } };

// 从子目录启动构建，安装后只保留运行制品，声明源和编译器均不参与发现与执行。
await using sandbox = await mkdtempDisposable(join(tmpdir(), "jr declaration release-"));
const app = join(sandbox.path, "consumer");
const author = join(sandbox.path, "author");
const sub = join(author, "sub");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, JR_INVOKED_AS: "global-jr", JR_HOME: join(sandbox.path, "home"),
  HOME: sandbox.path, USERPROFILE: sandbox.path, TEMP: sandbox.path, TMP: sandbox.path, TMPDIR: sandbox.path,
};
const run = promisify(execFile);
async function invoke(cwd: string, ...args: string[]): Promise<unknown> {
  const result = await run(process.execPath, [cli, ...args], { cwd, env, timeout: 45_000, windowsHide: true });
  return JSON.parse(result.stdout);
}
await mkdir(app);
await mkdir(sub, { recursive: true });
await writeFile(join(author, "input.d.ts"), "export interface Input { upload: (source: string) => Promise<string> }");
await writeFile(join(author, "entry.mjs"), 'export default (input, ctx) => ctx.call(input.upload, "sample");');
await writeFile(join(author, "jr.yaml"), `name: media
version: 1.0.0
description: 通过指定回调上传
exports:
  actions:
    send: {module: ./entry.mjs, declaration: {file: ./input.d.ts, export: Input}}
`);
await invoke(sub, "build");
await invoke(sub, "publish");
await writeFile(join(app, "jr.yaml"), "plugins: {media: ../author/feed/jr.yaml, store: ./store.mjs}");
await writeFile(join(app, "store.mjs"), 'export default input => "stored:" + input;');
await invoke(app, "install", "--project", ".");
await rename(author, join(sandbox.path, "offline"));
const info = await invoke(app, "plugin", "info", "send", "--alias", "media", "--project", ".");
assert(object(info) && typeof info.help === "string");
assert.deepEqual(info.callbacks, callbacks);
assert.match(info.help, /upload.*source: string.*Promise<string>/);
await writeFile(join(app, "request.yaml"), "run: {$media.send: {upload: {$store: {}}}}");
assert.deepEqual(await invoke(app, "run", "request.yaml"), [{ id: "default", result: "stored:sample" }]);
console.log("子目录构建、发行声明、安装后离线帮助和实际回调通过");
