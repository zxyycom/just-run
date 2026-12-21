// node workflows/media-stdin.ts；图片取色使用 Image Kit 的本地依赖。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { pythonBinding, type PythonAction } from "../plugins/native-process/index.ts";
import type { Json } from "../src/model.ts";

const root = join(import.meta.dirname, "..");
const kit = join(root, "plugins/image-kit");

await test("媒体管道按字节限长，文档字段只作为数据交给选定的进程", async () => {
  const { measure } = await import(pathToFileURL(join(kit, "actions.mjs")).href);
  // 只替换进程传输。在 Python 启动前检查实际交付的数据和拒绝条件。
  const packets: Json[] = [];
  const inspect = measure.bindPython(async ({ input }: { input: Json }) => packets.push(input));
  const read = (...chunks: Buffer[]) => inspect({ request: "-" }, {
    cli: { cwd: kit, stdin: () => Readable.from(chunks) },
  });
  const data = Buffer.from('{"images":{"$read":"甲"}}');
  const padding = Buffer.alloc(1024 * 1024 - data.length, 32);
  const split = data.indexOf("甲") + 1;
  await read(data.subarray(0, split), data.subarray(split), padding);
  await assert.rejects(read(data, padding, Buffer.from(" ")), /1 MiB/);
  await assert.rejects(read(Buffer.from("file: a\nfile: b")), /唯一字符串/);
  await assert.rejects(read(Buffer.from("request: other.json")), /不能再指定 request/);
  assert.deepEqual(packets, [{ images: { $read: "甲" }, baseDir: kit }]);
});

await test("嵌入和复用动作缺少请求内容时拒绝 -，不触碰宿主 stdin", async t => {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr host-"));
  const { measure } = await import(pathToFileURL(join(kit, "actions.mjs")).href);
  const tool: PythonAction & ReturnType<PythonAction["bindPython"]> = measure;
  const session = pythonBinding(tool, { version: "test", cwd: lab.path }).create();
  const stdin = t.mock.getter(process, "stdin", () => { throw new Error("读取了宿主 stdin"); });
  try {
    for (const action of [tool, session.action]) {
      await assert.rejects(action({ request: "-" }), /request.*标准输入/);
    }
    assert.equal(stdin.mock.callCount(), 0);
  } finally {
    await session.close();
  }
});

await test("同一份取色请求：CLI 的 - 相对调用目录，文件相对文档目录", () => {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr caller-"));
  const cwd = lab.path;
  const sub = join(cwd, "jobs");
  const media = join(sub, "media");
  mkdirSync(media, { recursive: true });
  writeFileSync(join(cwd, "jr.yaml"), JSON.stringify({
    plugins: { lib: join(kit, "jr.yaml") }, exports: { cli: { inspect: "lib#cli/image" } },
  }));
  const doc = "images: [样本.ppm]\npoints: [[0, 0]]\n";
  writeFileSync(join(sub, "job.yaml"), doc);
  writeFileSync(join(sub, "job.json"), JSON.stringify({ baseDir: "media", images: ["样本.ppm"], points: [[0, 0]] }));
  for (const [dir, rgb] of [[cwd, [255, 0, 0]], [sub, [0, 0, 255]], [media, [0, 255, 0]]] as const) {
    writeFileSync(join(dir, "样本.ppm"), Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from(rgb)]));
  }
  for (const [path, rgba] of [
    ["-", [255, 0, 0, 255]], ["jobs/job.yaml", [0, 0, 255, 255]], ["jobs/job.json", [0, 255, 0, 255]],
  ] as const) {
    const result = spawnSync(process.execPath, [join(root, "src/cli.ts"), "inspect", "measure", path], {
      cwd, input: path === "-" ? doc : "", encoding: "utf8", windowsHide: true, timeout: 15_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, IMAGE_KIT_PYTHON: process.env.IMAGE_KIT_PYTHON,
        JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "jr", HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd,
      },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).items[0].points[0].rgba, rgba);
  }
});
