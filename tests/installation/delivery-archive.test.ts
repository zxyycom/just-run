import assert from "node:assert/strict";
import { hash } from "node:crypto";
import { chmod, mkdtemp, mkdtempDisposable, mkdir, readFile, readdir, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { extractArchive, writeArchive } from "../../plugins/delivery/archive.ts";
import { main } from "../../plugins/delivery/install.ts";
import { verifyInstallation } from "../../plugins/delivery/managed.ts";
import { runScenario } from "../../plugins/extensions/development-probes/process.ts";

const marker = "\n/* JR-DELIVERY-ARCHIVE-1\n";

test("安装器 --help 给出 JR 离线包的直接安装命令、自检和随版用法入口", async () => {
  const installer = join(import.meta.dirname, "../../plugins/delivery/install.ts");
  const { stdout, stderr } = await runScenario(installer, ["--help"], AbortSignal.timeout(10_000));
  assert.equal(stderr, "");

  const text = stdout.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, " ")).join("\n");
  const install = /^node (?:\.\/)?just-run\.install\.mjs --dir (?!-)([^\s<>]+)$/m.exec(text);
  assert(install, "安装器帮助缺少可直接执行的 JR 离线首装命令（--dir）");
  const afterInstall = text.slice(install.index + install[0].length);
  const check = /^node (\S+) check$/m.exec(afterInstall);
  assert(check, "JR 首装示例后缺少 check 自检命令");
  const beforeCheck = afterInstall.slice(0, check.index);
  const cwd = /^cd (\S+)$/m.exec(beforeCheck)?.[1] ?? ".";

  for (const path of [install[1], cwd, check[1]]) {
    assert(!posix.isAbsolute(path) && !/[:\\]/.test(path), "示例应使用以 / 分隔的相对路径：" + path);
  }
  const base = "/example";
  const target = posix.resolve(base, install[1]);
  assert.notEqual(target, base, "安装包所在目录非空，不能用来首装");
  assert.equal(posix.resolve(base, cwd, check[1]), posix.join(target, "just-run.min.mjs"),
    "自检入口应指向 --dir 指定目录下的 just-run.min.mjs");
  assert.match(beforeCheck, /README\.md/);
  assert.match(afterInstall.slice(check.index), /\breadme\b/);
});

// 绕过写端的自动降级，让读端直接面对声明为通用的受限内容。
async function writePayload(file: string, payload: object) {
  const bytes = gzipSync(JSON.stringify(payload));
  await writeFile(file, marker + hash("sha256", bytes) + "\n" + bytes.toString("base64") + "\n*/\n");
}

test("通用归档可读旧载荷，新增引用只能指向项目内的清单，不能消除运行限制", async () => {
  await using lab = await mkdtempDisposable(join(tmpdir(), "jr-inputs-"));
  const file = join(lab.path, "app.mjs");
  const identity = { kind: "app", name: "demo", version: "1.0.0" };
  const manifests = ["project/jr.yaml", "project/tool.yaml"];
  async function extract(path: string, text: string, inputs?: object) {
    const files = {
      "start.mjs": "", "jr/just-run.min.mjs": "", "defaults/deployment.json": "{}",
      "project/jr.yaml": "deliveryPortable: true\nplugins: {tool: ./tool.yaml}", "project/tool.yaml": "name: tool",
      [path]: text,
    };
    const entries = [
      ...["defaults", "jr", "project"].map(path => ({ type: "dir", path, mode: 0o755 })),
      ...Object.entries(files).map(([path, body]) => ({
        type: "file", path, mode: 0o644, data: Buffer.from(body).toString("base64"), sha256: hash("sha256", body),
      })),
    ];
    const payload = { format: 2, platform: "any", node: "24.18.0", identity, entries, inputs };
    await writePayload(file, payload);
    return extractArchive(file, await mkdtemp(join(lab.path, "stage-")));
  }
  assert.deepEqual(await extract("project/data.txt", "legacy"), identity);
  const inputs = { manifests, packages: [] };
  assert.deepEqual(await extract("project/data.sql", "SELECT 1;", inputs), identity);
  await assert.rejects(extract("project/tool.yaml", "deliveryPortable: false", inputs), /受限文件.*tool\.yaml/);
  await assert.rejects(extract("project/package.json", '{"cpu":["x64"]}', inputs), /受限文件.*package\.json/);
  await assert.rejects(extract("project/addon.node", "native", inputs), /受限文件.*addon\.node/);
  await assert.rejects(extract("project/data.sql", "SELECT 1;", { manifests, packages: ["project/missing/package.json"] }), /清单文件无效.*missing/);
  await assert.rejects(extract("jr/package.json", "{}", { manifests, packages: ["jr/package.json"] }), /清单文件无效.*jr\/package/);
});

test("单文件保留内容和相对链接，拒绝损坏、错平台与无效条目", async () => {
  const root = await mkdtemp(join(tmpdir(), "jr-archive-test-"));
  try {
    const tree = join(root, "tree"), installer = join(root, "install.mjs"), bundle = join(root, "app.install.mjs"), stage = join(root, "stage");
    await mkdir(join(tree, "nested"), { recursive: true });
    await writeFile(join(tree, "nested", "tool"), "hello", { mode: 0o755 });
    await symlink("nested/tool", join(tree, "link"));
    for (const path of ["start.mjs", "jr/just-run.min.mjs", "project/jr.yaml", "defaults/deployment.json"]) {
      await mkdir(join(tree, path, ".."), { recursive: true });
      await writeFile(join(tree, path), "test");
    }
    await writeFile(installer, "console.log('installer');\n");
    const identity = { kind: "app" as const, name: "demo", version: "1.0.0" };
    await writeArchive(installer, tree, bundle, identity);
    await mkdir(stage);
    assert.deepEqual(await extractArchive(bundle, stage), identity);
    assert.equal(await readFile(join(stage, "nested/tool"), "utf8"), "hello");
    assert.equal(await readlink(join(stage, "link")), "nested/tool");
    const original = await readFile(bundle, "utf8");
    async function rejectArchive(name: string, expected: RegExp) {
      const stage = await mkdtemp(join(root, "rejected-"));
      await assert.rejects(extractArchive(join(root, name), stage), expected);
    }
    await writeFile(join(root, "broken"), original.replace(/([a-f0-9]{64})\n/, "0".repeat(64) + "\n"));
    await rejectArchive("broken", /归档摘要不符/);
    const pos = original.indexOf(marker), [, base64] = original.slice(pos + marker.length).split("\n");
    const payload = JSON.parse(gunzipSync(Buffer.from(base64, "base64")).toString());
    const rejectPayload = async (name: string, expected: RegExp) => {
      await writePayload(join(root, name), payload);
      await rejectArchive(name, expected);
    };
    payload.platform = "not-a-platform";
    await rejectPayload("wrong-platform", /平台不匹配/);
    payload.platform = process.platform + "-" + process.arch;
    const required = payload.entries.findIndex((entry: { path: string }) => entry.path === "start.mjs");
    const removed = payload.entries.splice(required, 1)[0];
    await rejectPayload("missing", /缺少必需文件.*start\.mjs/);
    payload.entries.splice(required, 0, removed);
    removed.data = Buffer.from("changed").toString("base64");
    await rejectPayload("file-corrupt", /文件摘要不符.*start\.mjs/);
    removed.data = Buffer.from("test").toString("base64");
    const originalPath = payload.entries[0].path;
    payload.entries[0].path = "../escape";
    await rejectPayload("traversal", /条目无效/);
    payload.entries[0].path = originalPath;
    payload.entries.push({ path: originalPath.toUpperCase(), type: "dir", mode: 0o755 });
    await rejectPayload("same-path", /路径重复/);
    await symlink("../../outside", join(tree, "bad-link"));
    await assert.rejects(writeArchive(installer, tree, join(root, "bad"), identity), /链接越界/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("归档按记录保留权限，升级能退役只读目录并回收暂存", { skip: process.platform === "win32" }, async () => {
  const root = await mkdtemp(join(tmpdir(), "jr-archive-mode-"));
  try {
    const tree = join(root, "tree"), installer = join(root, "install.mjs"), bundle = join(root, "bundle.mjs"), stage = join(root, "stage");
    const installed = join(root, "installed");
    const identity = { kind: "jr" as const, name: "just-run", version: "1.0.0" };
    await mkdir(tree);
    await mkdir(stage);
    await writeFile(installer, "// installer\n");
    await writeFile(join(tree, "just-run.min.mjs"), "// JR\n");
    await writeFile(join(tree, "CON.txt"), "not a portable path");
    await assert.rejects(writeArchive(installer, tree, bundle, identity), /归档路径无效/);
    await rm(join(tree, "CON.txt"));
    await mkdir(join(tree, "bin"));
    await writeFile(join(tree, "bin", "tool"), "read-only directory");
    await chmod(join(tree, "bin"), 0o555);
    await chmod(join(tree, "just-run.min.mjs"), 0o755);
    await writeArchive(installer, tree, bundle, identity);
    const prior = process.umask(0o077);
    try { await extractArchive(bundle, stage); } finally { process.umask(prior); }
    assert.equal((await stat(join(stage, "just-run.min.mjs"))).mode & 0o777, 0o755);
    assert.equal((await stat(join(stage, "bin"))).mode & 0o777, 0o555);
    await main(["--from", bundle, "--dir", installed]);
    assert.equal(await readFile(join(installed, "bin", "tool"), "utf8"), "read-only directory");
    await chmod(join(tree, "bin"), 0o700);
    await rm(join(tree, "bin"), { recursive: true });
    const next = join(root, "next.mjs");
    const version2 = { ...identity, version: "2.0.0" };
    await writeArchive(installer, tree, next, version2);
    await main(["--from", next, "--dir", installed, "--upgrade"]);
    assert.deepEqual(await verifyInstallation(installed), version2);
    assert.deepEqual(await readdir(installed), ["just-run.min.mjs", "manifest.json"]);
    assert(!(await readdir(root)).some(name => name.startsWith(".jr-delivery-") || name.endsWith(".jr-upgrade")));
  } finally {
    for (const name of ["tree", "stage", "installed", "installed.jr-upgrade/next", "installed.jr-upgrade/previous"]) {
      await chmod(join(root, name, "bin"), 0o700).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    }
    await rm(root, { recursive: true, force: true });
  }
});

test("纯 JR 的发行清单与指定归档首装一致，坏摘要不改变原安装", async () => {
  const root = await mkdtemp(join(tmpdir(), "jr-install-sources-"));
  try {
    const feed = join(root, "feed"), release = join(feed, "1.0.0");
    const tree = join(release, "files");
    const installer = join(root, "install.mjs"), bundle = join(root, "jr.install.mjs");
    const entry = "console.log('JR first');\n", resource = "sample resource\n";
    const identity = { kind: "jr" as const, name: "just-run", version: "1.0.0" };
    await mkdir(join(tree, "docs"), { recursive: true });
    await writeFile(join(tree, "just-run.min.mjs"), entry, { mode: 0o644 });
    await writeFile(join(tree, "docs", "README.md"), resource, { mode: 0o644 });
    await writeFile(join(feed, "jr.yaml"), JSON.stringify({ name: identity.name, versions: { "1.0.0": "./1.0.0/jr.yaml" } }));
    await writeFile(join(release, "jr.yaml"), JSON.stringify({
      name: identity.name, version: identity.version, exports: { cli: { jr: "./just-run.min.mjs" } },
      artifacts: { default: {
        "just-run.min.mjs": { url: "./files/just-run.min.mjs", sha256: hash("sha256", entry) },
        "docs/README.md": { url: "./files/docs/README.md", sha256: hash("sha256", resource) },
      } },
    }));
    await writeFile(installer, "// installer\n");
    await writeArchive(installer, tree, bundle, identity);
    const online = join(root, "新的 目录", "nested", "jr"), offline = join(root, "offline", "nested", "jr");
    await main(["--source", join(feed, "jr.yaml"), "--dir", online]);
    await main(["--from", bundle, "--dir", offline]);
    assert.deepEqual(await verifyInstallation(online), identity);
    assert.deepEqual(await verifyInstallation(offline), identity);
    const manifest = await readFile(join(online, "manifest.json"), "utf8");
    assert.equal(await readFile(join(offline, "manifest.json"), "utf8"), manifest);
    await writeFile(join(tree, "just-run.min.mjs"), "// corrupt\n");
    await assert.rejects(main(["--source", join(feed, "jr.yaml"), "--dir", online, "--upgrade"]), /摘要不符/);
    assert.equal(await readFile(join(online, "just-run.min.mjs"), "utf8"), entry);
    assert.equal(await readFile(join(online, "manifest.json"), "utf8"), manifest);
    const archive = await readFile(bundle, "utf8");
    await writeFile(bundle, archive.slice(0, archive.indexOf(marker) + marker.length));
    await assert.rejects(main(["--from", bundle, "--dir", online, "--upgrade"]), /归档格式损坏/);
    assert.equal(await readFile(join(online, "manifest.json"), "utf8"), manifest);
    assert.equal(await readFile(join(online, "just-run.min.mjs"), "utf8"), entry);
    assert.deepEqual(await readdir(join(online, "..")), ["jr"]);
    const version2 = { ...identity, version: "1.0.1" }, upgrade = join(root, "upgrade.install.mjs");
    await writeFile(join(online, "user.txt"), "keep");
    await writeFile(join(tree, "just-run.min.mjs"), "console.log('JR upgraded');\n");
    await writeArchive(installer, tree, upgrade, version2);
    await main(["--dir", online, "--upgrade"], upgrade);
    assert.deepEqual(await verifyInstallation(online), version2);
    assert.equal(await readFile(join(online, "user.txt"), "utf8"), "keep");
  } finally { await rm(root, { recursive: true, force: true }); }
});
