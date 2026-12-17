// node workflows/generate-project.ts：从空的安装目录运行公开发行件，渠道在安装后才绑定。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { hash } from "node:crypto";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { object } from "../src/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-generate-"));
const root = resolve(import.meta.dirname, "..");
const author = join(root, "plugins/generate");
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_OPTIONS: "--no-global-search-paths",
  HOME: lab.path, USERPROFILE: lab.path, TEMP: lab.path, TMP: lab.path, TMPDIR: lab.path,
  JR_INVOKED_AS: "global-jr", JR_HOME: join(lab.path, "home"), JR_GENERATE_ROOT: join(lab.path, "blobs"), JR_GENERATE_PROVIDER: "",
};
async function jr(cwd: string, ...args: string[]) {
  const { stdout } = await promisify(execFile)(process.execPath, [join(root, "src/cli.ts"), ...args],
    { env, cwd, windowsHide: true, timeout: 30_000 });
  return stdout;
}

const dist = join(lab.path, "dist");
await writeFile(join(lab.path, "jr.yaml"), "{}");
await jr(author, "build", dist);
await jr(author, "publish", dist, join(env.JR_HOME, "sources/local/generate"));
await jr(lab.path, "use", "generate");
const invoke = (...args: string[]) => jr(lab.path, "generate", ...args);
await assert.rejects(invoke("profiles"), { code: 1, stderr: /JR_GENERATE_PROVIDER/ });

env.JR_GENERATE_PROVIDER = join(root, "examples/generate/offline.mjs");
// 同一发行件的动作入口也要能独立运行，按返回摘要从宿主目录取件。
await writeFile(join(lab.path, "jr.yaml"), "limits: {submit: 1}\nplugins: {media: {project: generate, source: local}}");
await jr(lab.path, "install", "--project", ".");
await writeFile(join(lab.path, "action.yaml"), "run: {$media.generate: {profile: demo, model: echo, prompt: sample}}");
const digest = hash("sha256", "sample");
const result: unknown = JSON.parse(await jr(lab.path, "run", "action.yaml"));
assert.partialDeepStrictEqual(result, [{ result: { files: [{ sha256: digest, size: 6 }] } }]);
assert.equal(await readFile(join(env.JR_GENERATE_ROOT, digest), "utf8"), "sample");

await writeFile(join(lab.path, "demo.yaml"), "run: {$demo: {model: echo, prompt: hello}}");
const response: unknown = JSON.parse(await invoke("submit", "demo.yaml", "--output", "trial"));
const output = join(lab.path, "trial");
assert(object(response) && response.ok === true && response.receipt === join(output, "receipt.json"));
env.JR_GENERATE_PROVIDER = "";
const status: unknown = JSON.parse(await invoke("status", response.receipt));
assert.partialDeepStrictEqual(status, { ok: true, format: "just-run/media", state: "completed" });
assert(object(status));
assert(Array.isArray(status.items) && status.items.length === 1);
const item: unknown = status.items[0];
assert(object(item) && Array.isArray(item.files) && item.files.length === 1);
const file: unknown = item.files[0];
assert(object(file) && typeof file.path === "string" && dirname(resolve(file.path)) === output);
assert.partialDeepStrictEqual(file, { bytes: 5, sha256: hash("sha256", "hello") });
assert.equal(await readFile(file.path, "utf8"), "hello");
console.log("独立安装、按需绑定渠道、动作按摘要取件、命令离线交付和无渠道读取回执通过");
