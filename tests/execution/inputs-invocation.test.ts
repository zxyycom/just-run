import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { access, mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { readCommandInput, readInvocation } from "../../plugins/inputs/invocation.ts";
import { prepareInputs } from "../../plugins/inputs/inputs.ts";
import { object, type CliContext, type Json } from "../../plugins/contracts/model.ts";
import { runAction } from "../../plugins/cli/target.ts";

const limit = 1024 * 1024;
const slots = { show: ["/src"] };
const job = (value: Json) => ({ run: { $show: { src: { $file: value } } } });
const attachment = job("-");

function stream(...chunks: (string | Buffer)[]) {
  return {
    opens: 0,
    open() {
      this.opens++;
      return Readable.from(chunks);
    },
  };
}

test("只有直接执行取得命令上下文，求键和只读子调用不能借用 stdin", async () => {
  const cwd = tmpdir();
  const seen: { key?: CliContext; inner?: CliContext } = {};
  const direct = await runAction("outer", { value: { $inner: {} } }, new Map([
    ["outer", { version: "1", slots: ["/value"], plugin: {
      key: async (input, ctx) => {
        assert(object(input));
        seen.key = ctx.cli;
        await ctx.get(input.value);
        return "outer";
      },
      default: (_, ctx) => ctx.cli?.cwd,
    } }],
    ["inner", { version: "1", readOnly: true, plugin: {
      default: (_, ctx) => { seen.inner = ctx.cli; return null; },
    } }],
  ]), undefined, { cwd, command: "outer", stdin: () => assert.fail("不应打开标准输入") });
  assert.equal(direct, cwd);
  assert.deepEqual(seen, { key: undefined, inner: undefined });
});

test("标准输入允许 UTF-8 字符跨块，拒绝在字符中途结束", async () => {
  const doc = Buffer.from('"甲"');
  assert.equal(await readCommandInput("-", stream(doc.subarray(0, 2), doc.subarray(2))), "甲");
  await assert.rejects(readCommandInput("-", stream(doc.subarray(0, 2))), /UTF-8/);
});

test("同名附件分别相对请求文件、调用目录或显式 baseDir 读取", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const cwd = lab.path;
  const jobs = join(cwd, "jobs");
  const media = join(jobs, "media");
  for (const [dir, marker] of [[cwd, "caller"], [jobs, "job"], [media, "explicit"]]) {
    if (dir !== cwd) await mkdir(dir);
    await writeFile(join(dir, "a"), marker);
  }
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
});

test("未授权或多读者冲突不得打开流；请求文档的 stdin 不能再作附件", async () => {
  const cwd = tmpdir();
  let uploads = 0;
  const upload = async () => { uploads++; };
  const denied = stream("a");
  await assert.rejects(prepareInputs(attachment, slots, upload, undefined, { stdin: denied }), /src.*--inputs/);
  assert.equal(denied.opens, 0);
  const conflict = stream("a");
  const batch = { ...attachment, variants: { one: {}, two: {} } };
  await assert.rejects(prepareInputs(batch, slots, upload, cwd, { stdin: conflict }), /重复使用标准输入/);
  assert.equal(conflict.opens, 0);

  const document = stream(JSON.stringify(attachment));
  assert.deepEqual((await readInvocation("count", "-", cwd, document)).request, { run: { $count: "-" } });
  assert.equal(document.opens, 0);
  const { request, base, stdin } = await readInvocation("-", undefined, cwd, document);
  await assert.rejects(prepareInputs(request, slots, upload, base, { stdin }), /src.*请求文档/);
  assert.equal(document.opens, 1);
  assert.equal(uploads, 0);
});

test("补件后的 JSON 按 UTF-8 字节限长，超限不能先上传", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const jobs = lab.path;
  await writeFile(join(jobs, "a"), "job");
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
});

test("变体改写为 tasks 后才超过深度上限，也不能先上传", async () => {
  // data 从 /run/$show/data 移到 /tasks/0/run/$show/data，深度由 99 变为 101。
  let data: Json = 0;
  for (let i = 0; i < 96; i++) data = [data];
  const request = { run: { $show: { src: { $file: "-" }, data } }, variants: { one: {} } };
  let attempts = 0;
  await assert.rejects(prepareInputs(request, slots, async () => { attempts++; }, tmpdir(), { stdin: stream("x") }),
    /\/tasks\/0\/run\/\$show\/data.*过深/);
  assert.equal(attempts, 0);
});

test("附件替换后按整批核对展开预算，超限不能先上传第一个文件", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  await writeFile(join(lab.path, "a"), "x");
  await writeFile(join(lab.path, "b"), "y");
  // 每个槽由两个值变成三个，长键同时计入来源和结果路径。
  // 128 个槽每项约从 6 Mi 增至 9 Mi 字符：单项能交接，两项合计才超过当前展开预算。
  const key = "x".repeat(12 * 1024);
  const batchSlots = { show: ["/" + key + "/*"] };
  const show = (items: Json[]) => ({ $show: { [key]: items } });
  const run = show(["a", "b"].flatMap(file => Array.from({ length: 64 }, () => ({ $file: file }))));
  const batch = { run, variants: { one: {}, two: {} } };
  const uploads: string[] = [];
  const upload = async (digest: string) => { uploads.push(digest); };
  await assert.rejects(prepareInputs(batch, batchSlots, upload), /--inputs/, "原请求能展开到授权检查");
  await assert.rejects(prepareInputs(batch, batchSlots, upload, lab.path), /请求展开超限/);
  assert.deepEqual(uploads, []);
  await prepareInputs({ run }, batchSlots, upload, lab.path);
  assert.deepEqual(uploads.sort(), [hash("sha256", "x"), hash("sha256", "y")].sort());
});

test("超过文档上限的二进制附件仍按原字节传输，成功后清理暂存", async () => {
  const bytes = Buffer.alloc(limit + 1, 255);
  bytes[0] = 0;
  const sha256 = hash("sha256", bytes);
  const sent: string[] = [];
  const result = await prepareInputs(attachment, slots, async (id, file) => {
    assert.equal(id, sha256);
    assert.deepEqual(await readFile(file), bytes);
    sent.push(file);
  }, tmpdir(), { stdin: stream(bytes) });
  assert.deepEqual(result, { run: { $show: { src: { sha256, size: bytes.length } } } });
  assert.equal(sent.length, 1);
  await assert.rejects(access(sent[0]), { code: "ENOENT" });
});

test("附件传输失败或中途撤销都清理本次暂存", async () => {
  const cwd = tmpdir();
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    let staged = "";
    const work = prepareInputs(attachment, slots, async (_, file) => {
      await access(file);
      staged = file;
      if (cancel) controller.abort();
      else throw Object.assign(new Error("transport"), { statusCode: 503 });
    }, cwd, { stdin: stream("x"), signal: controller.signal });
    await assert.rejects(work, cancel ? { name: "AbortError" } : error => error instanceof Error &&
      "statusCode" in error && error.statusCode === 503 && ["src", cwd, "传输失败"].every(part => error.message.includes(part)));
    assert(staged);
    await assert.rejects(access(staged), { code: "ENOENT" });
  }
});
