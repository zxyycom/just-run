import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire, registerHooks } from "node:module";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

const fromInputs = createRequire(import.meta.resolve("@just-run/inputs"));
const fingerprint = pathToFileURL(fromInputs.resolve("@just-run/paths/fingerprint")).href;
const staging = import.meta.resolve("@just-run/inputs/stdin");
const loaded = new Set();
const hooks = registerHooks({
  load(url, context, next) {
    if (url === fingerprint || url === staging) loaded.add(url);
    return next(url, context);
  },
});
try {
  const { readInvocation } = await import("@just-run/inputs/invocation");
  const inline = await readInvocation("-", undefined, process.cwd(), {
    open: () => Readable.from(["run: {$count: hello}"]),
  });
  assert.deepEqual(inline.request, { run: { $count: "hello" } });
  const bytes = Buffer.from([0, 255]);
  let opens = 0;
  const { request, base, stdin } = await readInvocation("jobs/request.json", undefined, process.cwd(), {
    open() { opens++; return Readable.from([bytes]); },
  });
  assert.deepEqual([...loaded], [], "读请求不应加载附件处理");

  const { prepareInputs, InvalidSlots } = await import("@just-run/inputs");
  const sent = [];
  async function upload(digest, path) {
    sent.push([digest, await readFile(path)]);
  }
  const slots = { show: ["/src", "/stream"] };
  await assert.rejects(prepareInputs(request, { show: 1 }, upload, base, { stdin }), InvalidSlots);
  await assert.rejects(prepareInputs(request, slots, upload, undefined, { stdin }), /src.*授权/);
  assert.deepEqual([...loaded], [], "拒绝交接时不应加载摘要和暂存");
  assert.equal(opens, 0);
  assert.deepEqual(sent, []);

  const ready = await prepareInputs(request, slots, upload, base, { stdin });
  const src = { sha256: hash("sha256", "abc"), size: 3 };
  const stream = { sha256: hash("sha256", bytes), size: bytes.length };
  assert.equal(opens, 1);
  assert.deepEqual(ready, { run: { $show: { src, stream } } });
  assert.equal(sent.length, 2);
  assert.deepEqual(new Map(sent), new Map([[src.sha256, Buffer.from("abc")], [stream.sha256, bytes]]));
  assert.deepEqual(loaded, new Set([fingerprint, staging]));
} finally {
  hooks.deregister();
}
