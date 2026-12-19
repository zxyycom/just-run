// 在 Just Run 仓根目录运行：node workflows/inputs-invocation.ts
import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { access, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { readCommandInput, readInvocation } from "../plugins/cli/file-input.ts";
import { projectCommands } from "../plugins/cli/mounts.ts";
import { runCommand } from "../plugins/cli/tree.ts";
import { prepareInputs } from "../src/inputs.ts";
import { object, type Json } from "../src/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
const cwd = lab.path;
const jobs = join(cwd, "jobs");
const media = join(jobs, "media");
const service = join(cwd, "service");
for (const [dir, marker] of [[cwd, "caller"], [jobs, "job"], [media, "explicit"], [service, "host"]]) {
  if (dir !== cwd) await mkdir(dir);
  await writeFile(join(dir, "a"), marker);
}

const spec = {
  "read <doc> [--also <path>] [--note <text>]": {
    call: "$show", input: "file",
    inputFields: { baseDir: "directory", source: "file", also: "file", note: "text", out: "path" },
  },
};
const [command] = projectCommands({
  file: join(cwd, "jr.yaml"), name: "demo", version: "1.0.0", cli: spec, doc: {},
}, new Map()).declarations();
let opens = 0;
const stream = (...chunks: (string | Buffer)[]) => ({
  open() { opens++; return Readable.from(chunks.map(chunk => Buffer.from(chunk))); },
});
const read = (args: string[], content = "") =>
  runCommand("read", command.spec, args, async (_, data) => {
    assert(object(data) && typeof data.source === "string");
    // 接收方从自己的目录读；未在调用端定位的 a 会误读为 host。
    const readAtService = (path: string) => readFile(resolve(service, path), "utf8");
    const also = typeof data.also === "string" ? await readAtService(data.also) : null;
    return { source: await readAtService(data.source), also, note: data.note, out: data.out, label: data.label };
  }, "demo", readCommandInput, { cwd, stdin: stream(content) });

await writeFile(join(jobs, "data.yaml"), "source: a\nlabel: '-'\nout: result");
await writeFile(join(jobs, "other.yaml"), "baseDir: media\nsource: a");
async function success(args: string[], content = "") {
  const result = await read(args, content);
  assert.equal(result.exitCode, 0, result.stderr);
  const value: unknown = JSON.parse(result.stdout);
  assert(object(value));
  return value;
}
assert.deepEqual(await success(["jobs/data.yaml", "--also", "a"]),
  { source: "job", also: "caller", out: join(jobs, "result"), label: "-" });
assert.deepEqual(await success(["jobs/other.yaml", "--also", "a"]), { source: "explicit", also: "caller" });
for (const args of [["-", "--note", "-"], ["jobs/data.yaml", "--note=-", "--also", "-"]]) {
  const result = await read(args);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /note.*标准输入/);
  assert.equal(result.stdout, "");
}
assert.equal((await read(["-", "--help"])).exitCode, 0);
assert.equal(opens, 0, "帮助与可提前判定的冲突都不能消费 stdin");
assert.equal((await success(["-"], "source: a")).source, "caller");
for (const text of ["", "甲\r\n"]) {
  assert.equal((await success(["jobs/data.yaml", "--note", "-"], text)).note, text);
}
assert.equal((await success(["jobs/data.yaml", "--also", "-"], "附件")).also, "附件");
assert.deepEqual((await readInvocation("echo", "-", cwd)).request, { run: { $echo: "-" } });
console.log("文件、stdin、baseDir、选项的基准和原样字符串、空文本、读前冲突通过");

const limit = 1024 * 1024;
const doc = Buffer.from('"甲"');
const padding = Buffer.alloc(limit - doc.length, 32);
// 多字节字符跨块，文档按原始字节累计。
assert.equal(await readCommandInput("-", stream(doc.subarray(0, 2), doc.subarray(2), padding)), "甲");
await assert.rejects(readCommandInput("-", stream(doc, padding, " ")), /1 MiB/);
await assert.rejects(readCommandInput("-", stream("")), /为空/);
await assert.rejects(readCommandInput("-", stream(Buffer.from([255]))), /UTF-8/);

const slots = { show: ["/src"] };
const job = (value: Json) => ({ run: { $show: { src: { $file: value } } } });
const uploads: string[] = [];
async function upload(id: string, path: string) {
  const bytes = await readFile(path);
  uploads.push(bytes.toString());
  assert.equal(hash("sha256", bytes), id);
}
await writeFile(join(jobs, "job.json"), JSON.stringify(job("a")));
for (const target of ["jobs/job.json", "-"]) {
  const { request, base, stdin } = await readInvocation(target, undefined, cwd, stream(JSON.stringify(job("a"))));
  await prepareInputs(request, slots, upload, base, { stdin });
}
await prepareInputs(job({ path: "a", baseDir: "media" }), slots, upload, jobs);
assert.deepEqual(uploads, ["job", "caller", "explicit"]);
const before = opens;
const attachment = job("-");
await assert.rejects(prepareInputs(attachment, slots, upload, undefined, { stdin: stream("a") }), /--inputs/);
await assert.rejects(prepareInputs(attachment, slots, upload, jobs), /未提供|没有提供/);
await assert.rejects(prepareInputs({ ...attachment, variants: { one: {}, two: {} } }, slots, upload, jobs,
  { stdin: stream("a") }), error => error instanceof Error &&
    ["one", "two", "标准输入"].every(field => error.message.includes(field)));
const opaque = { run: { $show: { label: { $file: "-" } } } };
assert.deepEqual(await prepareInputs(opaque, slots, upload, jobs, { stdin: stream("a") }), opaque);
assert.equal(opens, before);
const outer = await readInvocation("-", undefined, cwd, stream(JSON.stringify(attachment)));
await assert.rejects(prepareInputs(outer.request, slots, upload, outer.base, { stdin: outer.stdin }), /src.*请求文档/);
assert.equal(opens, before + 1);
await assert.rejects(prepareInputs(job("missing"), slots, upload, jobs), error =>
  error instanceof Error && error.message.includes("src/$file") && error.message.includes(jobs));
assert.equal(uploads.length, 3);
// 提前撤销不能占用唯一读者；下一次调用仍能消费同一条流。
const untouched = stream("next");
await assert.rejects(prepareInputs(attachment, slots, upload, jobs,
  { stdin: untouched, signal: AbortSignal.abort() }), { name: "AbortError" });
assert.equal(await readCommandInput("-", untouched), "next");
console.log("1 MiB 文档边界、附件基准、未授权、未声明、缺失、跨阶段重复读取通过");

// 文件替换为引用会改变 JSON 体积。边界按 UTF-8 字节算，超限时不得留下已补的附件。
const sized = (label: string) => ({ run: { $show: { src: { $file: "a" }, label } } });
const wire = { run: { $show: { src: { sha256: hash("sha256", "job"), size: 3 }, label: "甲" } } };
const label = "甲" + "x".repeat(limit - Buffer.byteLength(JSON.stringify(wire)));
let attempts = 0;
const record = async () => { attempts++; };
const accepted = await prepareInputs(sized(label), slots, record, jobs);
assert.equal(Buffer.byteLength(JSON.stringify(accepted)), limit);
assert.equal(attempts, 1);
await assert.rejects(prepareInputs(sized(label + "x"), slots, record, jobs), /1 MiB/);
assert.equal(attempts, 1, "超限不得先补件");

const binary = Buffer.alloc(limit + 1, 255);
binary[0] = 0;
for (const bytes of [Buffer.alloc(0), binary]) {
  const sha256 = hash("sha256", bytes);
  let staged = "";
  const result = await prepareInputs(attachment, slots, async (id, file) => {
    assert.equal(id, sha256);
    assert.deepEqual(await readFile(file), bytes);
    staged = file;
  }, jobs, { stdin: stream(bytes) });
  assert.deepEqual(result, { run: { $show: { src: { sha256, size: bytes.length } } } });
  assert(staged, "必须实际补件，才能核对暂存文件已释放");
  await assert.rejects(access(staged), { code: "ENOENT" });
}
for (const cancel of [true, false]) {
  const controller = new AbortController();
  let staged = "";
  const work = prepareInputs(attachment, slots, async (_, file) => {
    await access(file);
    staged = file;
    if (cancel) controller.abort();
    else throw new Error("transport");
  }, cwd, { stdin: stream("x"), signal: controller.signal });
  await assert.rejects(work, cancel ? { name: "AbortError" } : error => error instanceof Error &&
    ["src", cwd, "传输失败"].every(part => error.message.includes(part)));
  assert(staged);
  await assert.rejects(access(staged), { code: "ENOENT" });
}
console.log("空附件、超 1 MiB 原始字节、传输失败和取消释放通过");
