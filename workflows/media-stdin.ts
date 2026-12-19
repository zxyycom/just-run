// node workflows/media-stdin.ts；图片取色使用 Image Kit 的本地依赖。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { pythonBinding, type PythonAction } from "../plugins/native-process/index.ts";

const root = join(import.meta.dirname, "..");
const kit = join(root, "plugins/image-kit");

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
  mkdirSync(sub);
  writeFileSync(join(cwd, "jr.yaml"), JSON.stringify({
    plugins: { lib: join(kit, "jr.yaml") }, exports: { cli: { inspect: "lib#cli/image" } },
  }));
  const doc = "images: [样本.ppm]\npoints: [[0, 0]]\n";
  writeFileSync(join(sub, "job.yaml"), doc);
  for (const [dir, rgb] of [[cwd, [255, 0, 0]], [sub, [0, 0, 255]]] as const) {
    writeFileSync(join(dir, "样本.ppm"), Buffer.concat([Buffer.from("P6\n1 1\n255\n"), Buffer.from(rgb)]));
  }
  function call(path: string, input: string) {
    const result = spawnSync(process.execPath, [join(root, "src/cli.ts"), "inspect", "measure", path], {
      cwd, input, encoding: "utf8", windowsHide: true, timeout: 15_000,
      env: { ...process.env, JR_HOME: join(cwd, "home"), JR_INVOKED_AS: "jr" },
    });
    if (result.error) throw result.error;
    return result;
  }
  for (const [path, rgba] of [["-", [255, 0, 0, 255]], ["jobs/job.yaml", [0, 0, 255, 255]]] as const) {
    const result = call(path, path === "-" ? doc : "");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).items[0].points[0].rgba, rgba);
  }
  const empty = call("-", "");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /标准输入.*空/);
});
