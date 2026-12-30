import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readFile, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareSite, siteSettings, validateSite } from "../../plugins/delivery/site.ts";

const listen = "listen: 127.0.0.1:7310\n";

async function prepareServiceFile(root: string) {
  await mkdir(join(root, "project"), { recursive: true });
  await mkdir(join(root, "defaults"), { recursive: true });
  await writeFile(join(root, "defaults/deployment.json"), JSON.stringify({ config: "service.yaml" }));
  return join(root, "project/service.yaml");
}

test("现场只合并允许的覆盖；无效修改和不再接受该覆盖的新版均不改旧值", async () => {
  await using temp = await mkdtempDisposable(join(tmpdir(), "jr-site-"));
  const old = join(temp.path, "old");
  const next = join(temp.path, "new");
  const file = join(old, "settings/site.json");
  await writeFile(await prepareServiceFile(old), listen + "site: [port, data]\n");
  await prepareSite(old, join(temp.path, "target"), false, { port: "7311", data: "scratch" });
  assert.deepEqual((await siteSettings(old)).values, { port: 7311, data: "scratch" });
  const current = await siteSettings(old, ["unset", "port"]);
  assert.deepEqual(current.values, { port: 7310, data: "scratch" });
  assert.deepEqual(current.sources, { port: "default", data: "site" });
  const saved = await readFile(file);
  for (const port of ["0", "65536", "1.2", "80x"]) {
    await assert.rejects(siteSettings(old, ["set", "port", port]), /port/);
    assert.deepEqual(await readFile(file), saved, port);
  }
  for (const dir of ["../other", "/tmp", "project", "JR", "settings", "defaults", "COM¹"]) {
    await assert.rejects(siteSettings(old, ["set", "data", dir]), /data/);
    assert.deepEqual(await readFile(file), saved, dir);
  }
  await writeFile(await prepareServiceFile(next), listen + "site: [port]\n");
  await assert.rejects(prepareSite(next, old, true, {}), /data/);
  assert.deepEqual(await readFile(file), saved);
  await siteSettings(old, ["unset", "data"]);
  await prepareSite(next, old, true, {});
  await assert.rejects(siteSettings(next, ["set", "data", "other"]), /未声明/);
});

test("部署前拒绝原机路径、预先授权和未声明配置；现场数据和配置不跟随目录链接", async () => {
  await using temp = await mkdtempDisposable(join(tmpdir(), "jr-site-"));
  const file = await prepareServiceFile(temp.path);
  for (const config of ["state: /var/jobs.json", "state: CON.json", "auth: {local: true}", "allowAttach: true", "init: {plugins: {}}", "site: [auth]"]) {
    await writeFile(file, listen + config);
    const field = config.split(":")[0];
    await assert.rejects(validateSite(temp.path), new RegExp(`service\\.yaml.*${field}`));
  }
  await writeFile(file, listen + "site: [port, data]");
  const target = join(temp.path, "project");
  await symlink(target, join(temp.path, "scratch"), "junction");
  await assert.rejects(siteSettings(temp.path, ["set", "data", "scratch"]), /scratch/);
  await symlink(target, join(temp.path, "settings"), "junction");
  await assert.rejects(siteSettings(temp.path, ["set", "port", "7311"]), /settings/);
});

test("升级不能通过更改 state 绕开现场检查点（含只剩增量的情况）", async () => {
  await using temp = await mkdtempDisposable(join(tmpdir(), "jr-site-"));
  const old = join(temp.path, "old");
  const next = join(temp.path, "new");
  const data = join(old, "scratch");
  const state = join(data, "jobs.json");
  await writeFile(await prepareServiceFile(old), listen + "site: [data]\n");
  await prepareSite(old, old, false, { data: "scratch" });
  const file = await prepareServiceFile(next);
  const template = "listen: 127.0.0.1:7312\nsite: [data]\n";
  await writeFile(file, template + "state: new-jobs.json\n");
  // 不会丢失状态时允许调整模板。
  await prepareSite(next, old, true, {});
  await mkdir(data);
  await mkdir(state + ".journal");
  await assert.rejects(prepareSite(next, old, true, {}), /state.*scratch.*jobs\.json/);
  await rmdir(state + ".journal");
  await writeFile(state, "old checkpoint");
  await assert.rejects(prepareSite(next, old, true, {}), /state.*scratch.*jobs\.json/);
  await writeFile(file, template + "state: jobs.json\n");
  await prepareSite(next, old, true, {});
  assert.equal(await readFile(state, "utf8"), "old checkpoint");
  assert.deepEqual((await siteSettings(old)).values, { port: 7310, data: "scratch" });
});
