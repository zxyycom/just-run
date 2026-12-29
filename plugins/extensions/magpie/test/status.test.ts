import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { gateway } from "./offline.ts";

test("单独导入 /status 不需要默认加载器；只向宿主交出实际需要的网关请求", async t => {
  const blocked: string[] = [];
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === "@just-run/settings" || /^@just-run\/(local|execution)(\/|$)/.test(name)) {
        blocked.push(name);
        throw Error("未提供 " + name);
      }
      return next(name, context);
    },
  });
  t.after(() => hooks.deregister());
  const { status } = await import("@just-run/magpie/status");
  const { dir, calls } = await gateway(t, [], () => { throw Error("不应发送"); });
  const root = join(dir, "jr-home");
  const settings = join(root, "settings/@just-run/magpie");
  await mkdir(settings, { recursive: true });
  await writeFile(join(settings, "settings.yaml"), "gateway: {$locate: {id: 7}}\ncacheDir: {$unused: {}}\n");
  delete process.env.JR_MAGPIE_CACHE_DIR;
  const run = t.mock.fn(async () => join(dir, "gateway.json"));
  const expected = { port: 3425, name: "magpie" };
  assert.deepEqual(await status(), expected);
  assert.deepEqual(await status({ run }), expected);
  assert.equal(run.mock.callCount(), 0);

  delete process.env.JR_MAGPIE_GATEWAY;
  await assert.rejects(status(), /gateway.*缺少执行端.*run/);
  assert.deepEqual(await status({ run }), expected);
  assert.deepEqual(run.mock.calls.map(call => call.arguments), [[{ run: { $locate: { id: 7 } } }, root]]);
  assert.deepEqual(calls, Array(3).fill("3425 /api/hello"));
  assert.deepEqual(blocked, []);
});

test("文件取值只接收声明范围内的路径；失败不泄漏诊断，也不回退到全局静态值", async t => {
  const { status } = await import("@just-run/magpie/status");
  const { dir, home, calls } = await gateway(t, [], () => { throw Error("不应发送"); });
  delete process.env.JR_MAGPIE_GATEWAY;
  const settings = join(dir, "jr-home/settings/@just-run/magpie");
  const requests = join(home, ".config/jr/settings/@just-run/magpie/settings.jr");
  await mkdir(settings, { recursive: true });
  const file = join(dir, "gateway.json");
  await writeFile(join(settings, "settings.yaml"), JSON.stringify({ gateway: file }));
  assert.deepEqual(await status(), { port: 3425, name: "magpie" });
  assert.deepEqual(calls.splice(0), ["3425 /api/hello"]);
  await mkdir(requests, { recursive: true });
  await writeFile(join(requests, "paths.yaml"), "provides: [gateway]\nrun: {$paths: {}}\n");
  await assert.rejects(status({ run: async () => { throw Error("private"); } }), /^(?!.*private).*无法读取 gateway/s);
  await assert.rejects(status({ run: async () => ({ gateway: file, cacheDir: dir }) }), /无法读取 gateway/);
  await assert.rejects(status({ run: async () => ({ gateway: "relative" }) }), /gateway.*本机绝对路径/);
  assert.deepEqual(calls, []);
  const selected = join(dir, "selected.json");
  await writeFile(selected, JSON.stringify({ addr: "127.0.0.1:4567", pid: 2, started: "selected" }));
  assert.deepEqual(await status({ run: async () => ({ gateway: selected }) }), { port: 4567, name: "magpie" });
  assert.deepEqual(calls, ["4567 /api/hello"]);
});

test("用户层请求省略 gateway 时继续取全局值，取消后不能再启动全局动作", async t => {
  const { status } = await import("@just-run/magpie/status");
  const { dir, home, calls } = await gateway(t, [], () => { throw Error("不应发送"); });
  delete process.env.JR_MAGPIE_GATEWAY;
  const global = join(dir, "jr-home/settings/@just-run/magpie");
  const user = join(home, ".config/jr/settings/@just-run/magpie/settings.jr");
  await mkdir(global, { recursive: true });
  await mkdir(user, { recursive: true });
  await writeFile(join(global, "settings.yaml"), "gateway: {$locate: {}}\n");
  await writeFile(join(user, "paths.yaml"), "provides: [gateway]\nrun: {$paths: {}}\n");

  const controller = new AbortController();
  const requests: unknown[] = [];
  const query = (cancel: boolean) => status({
    signal: controller.signal,
    async run({ run }) {
      requests.push(run);
      if (isDeepStrictEqual(run, { $locate: {} })) return join(dir, "gateway.json");
      if (cancel) controller.abort(Error("private"));
      return {};
    },
  });
  assert.deepEqual(await query(false), { port: 3425, name: "magpie" });
  assert.deepEqual(requests.splice(0), [{ $paths: {} }, { $locate: {} }]);
  assert.deepEqual(calls.splice(0), ["3425 /api/hello"]);
  await assert.rejects(query(true), { name: "AbortError", message: /^(?!.*private).*取消/s });
  assert.deepEqual(requests, [{ $paths: {} }]);
  assert.deepEqual(calls, []);
});

test("状态查询在取值前后响应取消，不回显原因；取值成功仍须核对服务身份", async t => {
  const { status } = await import("@just-run/magpie/status");
  const { dir, calls } = await gateway(t, [], () => { throw Error("不应发送"); }, {
    hello: () => ({ name: "other" }),
  });
  delete process.env.JR_MAGPIE_GATEWAY;
  const settings = join(dir, "jr-home/settings/@just-run/magpie");
  await mkdir(settings, { recursive: true });
  await writeFile(join(settings, "settings.yaml"), "gateway: {$locate: {}}\n");
  const controller = new AbortController();
  const run = t.mock.fn(async () => {
    controller.abort(Error("private"));
    throw Error("private");
  });
  const cancelled = { name: "AbortError", message: /^(?!.*private).*取消/s };
  await assert.rejects(status({ signal: AbortSignal.abort(Error("private")), run }), cancelled);
  assert.equal(run.mock.callCount(), 0);
  await assert.rejects(status({ signal: controller.signal, run }), cancelled);
  assert.equal(run.mock.callCount(), 1);
  assert.deepEqual(calls, []);
  await assert.rejects(status({ run: async () => join(dir, "gateway.json") }), /不是 Magpie/);
  assert.deepEqual(calls, ["3425 /api/hello"]);
});
