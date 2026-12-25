// 本地源码、pnpm 插件包与 JR 发行制品选择同一服务入口。只用临时离线存储。
import { sourceLauncher } from "../support/launcher.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtempDisposable, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost } from "../../plugins/service/host/host.ts";
import { object } from "../../plugins/contracts/model.ts";

await using lab = await mkdtempDisposable(join(tmpdir(), "jr-project-delivery-"));
const at = (path: string) => join(lab.path, path);
const cli = process.argv[2] ? resolve(process.argv[2]) : sourceLauncher;
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
  TMPDIR: lab.path, TEMP: lab.path, TMP: lab.path, HOME: lab.path, USERPROFILE: lab.path,
  JR_HOME: at("home"), JR_INVOKED_AS: "global-jr", pnpm_config_store_dir: at("store"), pnpm_config_offline: "true",
  PNPM_HOME: at("pnpm"), APPDATA: at("roaming"), LOCALAPPDATA: at("local"), XDG_CONFIG_HOME: at("config"),
};
process.env.JR_HOME = env.JR_HOME;
const put = (path: string, value: unknown) => writeFile(at(path), typeof value === "string" ? value : JSON.stringify(value));
function run(dir: string, ...args: string[]) {
  execFileSync(process.execPath, [cli, ...args], { cwd: at(dir), env, windowsHide: true, timeout: 60_000, stdio: "pipe" });
}
for (const path of ["provider", "consumer", "installed"]) await mkdir(at(path));
await put("provider/package.json", { name: "meter", type: "module", version: "1.0.0", files: ["jr.yaml", "measure.mjs", "count.mjs"] });
// 随包程序是资源，不是导出入口。只在原目录可见或只收录非脚本资源都会使调用失败。
await put("provider/count.mjs", "console.log(process.argv[2].length)");
await put("provider/measure.mjs", `
  import { execFileSync } from "node:child_process";
  import { fileURLToPath } from "node:url";
  export default function measure(text) {
    const program = fileURLToPath(new URL("./count.mjs", import.meta.url));
    return Number(execFileSync(process.execPath, [program, text], { encoding: "utf8", windowsHide: true, timeout: 5000 }));
  }`);
await put("provider/jr.yaml", {
  name: "meter", version: "1.0.0", description: "测量", defaultService: "watch", resources: ["./count.mjs"],
  exports: { actions: { count: "./measure.mjs" }, services: { watch: { actions: ["count"], triggers: ["change"] } },
    triggers: { change: { objects: ["hello"], when: { event: "change" }, request: { run: { $count: "$trigger.object" } } } } },
});
run("provider", "pack", "../meter.tgz");
run("provider", "build", "../dist");
run("provider", "publish", "../dist", "../feed");
await put("consumer/package.json", { name: "consumer", private: true });
await put("consumer/jr.yaml", { plugins: {} });
run("consumer", "add", "../meter.tgz", "--project", ".");
await put("installed/jr.yaml", { plugins: { meter: "../feed/jr.yaml" } });
run("installed", "install", "--project", ".");
await rename(at("provider"), at("offline"));
for (const source of ["consumer", "installed"]) {
  await put(source + ".yaml", { state: source + ".json", log: "access.log" });
  const host = await openHost(at(source + ".yaml"));
  try {
    const input = { project: source + "/jr.yaml", alias: "meter" };
    const result = await host.manage("preview-attach", input);
    assert("preview" in result && object(result.preview) && typeof result.preview.revision === "string");
    assert.equal(result.preview.kind, source === "consumer" ? "package" : "release");
    await assert.rejects(host.manage("preview-attach", { ...input, dev: true }), /仅本地源码/);
    await host.manage("attach", { ...input, revision: result.preview.revision });
    await host.manage("event", { source: "change", object: "hello", sequence: 1 });
    const end = Date.now() + 5000;
    for (;;) {
      const status = (await host.list(0, 1)).items[0]?.status;
      if (status === "done") break;
      assert(["queued", "running"].includes(status), source + " 触发未完成：" + status);
      if (Date.now() > end) assert.fail("未得到触发结果：" + source);
      await delay(10);
    }
    const batch = await host.list(0, 2);
    assert.equal(batch.total, 1);
    assert.equal(batch.items[0].items.length, 1);
    assert.partialDeepStrictEqual(batch.items[0].items[0], { action: "count", status: "done", result: 5 });
  } finally { await host.close(); }
}
