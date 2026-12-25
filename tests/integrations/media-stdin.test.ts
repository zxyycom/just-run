import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { pythonBinding, type PythonAction } from "../../plugins/native-process/index.ts";
import type { Json } from "../../plugins/contracts/model.ts";

const root = join(import.meta.dirname, "../..");
const kit = join(root, "plugins/extensions/image-kit");

test("媒体管道按字节限长，文档字段只作为数据交给选定的进程", async () => {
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

test("嵌入和复用动作缺少请求内容时拒绝 -，不触碰宿主 stdin", async t => {
  using lab = mkdtempDisposableSync(join(tmpdir(), "jr host-"));
  t.mock.property(process, "env", { IMAGE_KIT_PYTHON: join(lab.path, "missing") });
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
