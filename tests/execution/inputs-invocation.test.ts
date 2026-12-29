import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { access, mkdir, mkdtempDisposable, readdir, readFile, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { runCommand } from "../../plugins/cli/tree.ts";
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

test("命令解析、帮助不读 stdin，只有动作主动取用才能消费一次", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const cwd = lab.path;
  const command = { "<manifest> [--profile <name>]": "$show" };
  const stdin = stream("profile: inside");
  for (const manifest of ["missing.json", "-"]) {
    const result = await runCommand("read", command, [manifest, "--profile", "work"],
      async (_, data, cli) => ({ data, cwd: cli.cwd }), "jr read", { cwd, stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { data: { manifest, profile: "work" }, cwd });
  }
  const read = (args: string[]) => runCommand("read", command, args, async (_, input, cli) => {
    const content = await text(cli.stdin());
    assert.throws(() => cli.stdin(), /重复使用标准输入/);
    return { input, text: content };
  }, "jr read", { cwd, stdin });
  assert.equal((await read(["-", "--help"])).exitCode, 0);
  assert.equal(stdin.opens, 0, "解析直接参数和帮助不消费 stdin");
  const consumed = await read(["-"]);
  assert.equal(consumed.exitCode, 0, consumed.stderr);
  assert.deepEqual(JSON.parse(consumed.stdout), { input: { manifest: "-" }, text: "profile: inside" });
  assert.equal(stdin.opens, 1);
});

test("只有直接执行取得命令上下文，求键和只读子调用不能借用 stdin", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const cwd = lab.path;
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

test("UTF-8 文档按字节累计，允许跨块字符和恰好 1 MiB，拒绝超限、空流和非法编码", async () => {
  const doc = Buffer.from('"甲"');
  const padding = Buffer.alloc(limit - doc.length, 32);
  // 多字节字符跨块，文档按原始字节累计。
  assert.equal(await readCommandInput("-", stream(doc.subarray(0, 2), doc.subarray(2), padding)), "甲");
  await assert.rejects(readCommandInput("-", stream(doc, padding, " ")), /1 MiB/);
  await assert.rejects(readCommandInput("-", stream("")), /为空/);
  await assert.rejects(readCommandInput("-", stream(Buffer.from([255]))), /UTF-8/);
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

test("整批授权和读者冲突在消费 stdin 前拒绝；先读文档后不能再读附件", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const cwd = lab.path;
  const jobs = join(cwd, "jobs");
  await mkdir(jobs);
  let uploads = 0;
  const upload = async () => { uploads++; };
  const denied = stream("a");
  await assert.rejects(prepareInputs(attachment, slots, upload, undefined, { stdin: denied }), /src.*--inputs/);
  assert.equal(denied.opens, 0);
  await assert.rejects(prepareInputs(attachment, slots, upload, jobs), /未提供|没有提供/);
  const conflict = stream("a");
  await assert.rejects(prepareInputs({ ...attachment, variants: { one: {}, two: {} } }, slots, upload, jobs,
    { stdin: conflict }), error => error instanceof Error &&
      ["one", "two", "标准输入"].every(field => error.message.includes(field)));
  assert.equal(conflict.opens, 0);
  const opaque = { run: { $show: { label: { $file: "-" } } } };
  const document = stream(JSON.stringify(attachment));
  assert.deepEqual(await prepareInputs(structuredClone(opaque), slots, upload, jobs, { stdin: document }), opaque);
  assert.deepEqual((await readInvocation("count", "-", cwd, document)).request, { run: { $count: "-" } });
  assert.equal(document.opens, 0);
  const outer = await readInvocation("-", undefined, cwd, document);
  assert.equal(outer.stdin, document);
  assert.equal(document.opens, 1);
  await assert.rejects(prepareInputs(outer.request, slots, upload, outer.base, { stdin: outer.stdin }), /src.*请求文档/);
  assert.equal(document.opens, 1);
  await assert.rejects(prepareInputs(job("missing"), slots, upload, jobs), error =>
    error instanceof Error && error.message.includes("src/$file") && error.message.includes(jobs));
  // 提前撤销不能占用唯一读者；下一次调用仍能消费同一条流。
  const untouched = stream("next");
  await assert.rejects(prepareInputs(attachment, slots, upload, jobs,
    { stdin: untouched, signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(untouched.opens, 0);
  assert.equal(uploads, 0, "拒绝或未命中槽位时不能传输");
  assert.equal(await readCommandInput("-", untouched), "next");
});

test("并发准备带调度的附件时，每批使用调用时的 stdin", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const request = { ...attachment, schedule: { limits: { cpu: 1 } } };
  const resolvers = { stdin: stream("A") };
  async function prepare() {
    const sent: string[] = [];
    await prepareInputs(request, slots, async (_, file) => {
      sent.push(await readFile(file, "utf8"));
    }, lab.path, resolvers);
    return sent;
  }
  const first = prepare();
  resolvers.stdin = stream("B");
  assert.deepEqual(await Promise.allSettled([first, prepare()]), [
    { status: "fulfilled", value: ["A"] },
    { status: "fulfilled", value: ["B"] },
  ]);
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

test("变体交接为 tasks 后按整份请求检查深度，超限不上传也不留 stdin 暂存", async t => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  // tmpdir() 可能直接读进程的环境变量，而非替换后的 process.env 对象。
  const temp = process.platform === "win32" ? "TEMP" : "TMPDIR";
  const previous = process.env[temp];
  t.after(() => {
    if (previous === undefined) delete process.env[temp];
    else process.env[temp] = previous;
  });
  process.env[temp] = lab.path;
  assert.equal(tmpdir(), lab.path);
  let attempts = 0;
  const prepare = (data: Json) => prepareInputs({
    run: { $show: { src: { $file: "-" }, data } }, variants: { one: {} },
  }, slots, async () => { attempts++; }, lab.path, { stdin: stream("x") });

  // data 从 /run/$show/data 移到 /tasks/0/run/$show/data，深度从 3 变为 5。
  let value: Json = 0;
  for (let i = 0; i < 95; i++) value = [value];
  await assert.rejects(prepare([value]), /\/tasks\/0\/run\/\$show\/data.*过深/);
  assert.equal(attempts, 0);
  assert.deepEqual(await readdir(lab.path), []);
  const src = { sha256: hash("sha256", "x"), size: 1 };
  assert.deepEqual(await prepare(value), { tasks: [{ id: "one", run: { $show: { src, data: value } } }] });
  assert.equal(attempts, 1);
});

test("同一附件替换出的每个引用都计入整批节点预算，超限不能先上传", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  await writeFile(join(lab.path, "a"), "x");
  // 100 项变体展开后有 99,902 个值；每处 $file 换成 sha256 和 size 后合计 100,002 个。
  const request = {
    run: { $show: { src: { $file: "a" }, values: Array(992).fill(0) } },
    variants: Object.fromEntries(Array.from({ length: 100 }, (_, i) => ["v" + i, {}])),
  };
  let attempts = 0;
  await assert.rejects(prepareInputs(request, slots, async () => { attempts++; }, lab.path), /\/tasks\/.*过大/);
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
  const accepted = await prepareInputs({ run }, batchSlots, upload, lab.path);
  const a = { sha256: hash("sha256", "x"), size: 1 }, b = { sha256: hash("sha256", "y"), size: 1 };
  assert.deepEqual(accepted, { run: show([...Array(64).fill(a), ...Array(64).fill(b)]) });
  assert.deepEqual(uploads.sort(), [a.sha256, b.sha256].sort());
});

test("空附件和超过 1 MiB 的二进制附件都按原字节补传，成功后清理暂存", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const jobs = lab.path;
  const binary = Buffer.alloc(limit + 1, 255);
  binary[0] = 0;
  for (const bytes of [Buffer.alloc(0), binary]) {
    const sha256 = hash("sha256", bytes);
    const sent: { id: string; file: string; bytes: Buffer }[] = [];
    const result = await prepareInputs(attachment, slots, async (id, file) => {
      sent.push({ id, file, bytes: await readFile(file) });
    }, jobs, { stdin: stream(bytes) });
    assert.deepEqual(result, { run: { $show: { src: { sha256, size: bytes.length } } } });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, sha256);
    assert.deepEqual(sent[0].bytes, bytes);
    await assert.rejects(access(sent[0].file), { code: "ENOENT" });
  }
});

test("附件传输失败或中途撤销都清理本次暂存", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const cwd = lab.path;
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
