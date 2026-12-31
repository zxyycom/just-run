// node tests/distribution/public-modules.integration.ts <已核验的候选附件绝对目录>
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync,
  renameSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { object } from "../../plugins/contracts/values.ts";
import { pnpm, readPackedManifest } from "../../plugins/pnpm/pnpm.ts";
import { exactVersion } from "../../plugins/sources/release.ts";
import example from "../../examples/public-modules/package.json" with { type: "json" };

const [assets, ...extra] = process.argv.slice(2);
assert(assets && isAbsolute(assets) && !extra.length, "需要本批已验收的附件目录绝对路径");
const offline = process.env.pnpm_config_offline === "true";
const registry = offline ? process.env.pnpm_config_registry : process.env.JR_PUBLIC_MODULES_REGISTRY;
assert(registry && (/^http:\/\/127\.0\.0\.1:\d+\/$/.test(registry) || !offline && registry === "https://registry.npmjs.org/"),
  "请显式指定 JR_PUBLIC_MODULES_REGISTRY；预热离线复跑须提供回环 pnpm_config_registry");
const repository = resolve(import.meta.dirname, "../..");
const source = join(repository, "examples/public-modules");
const scratch = realpathSync(tmpdir());
assert(!(scratch + sep).startsWith(repository + sep), "请将临时目录设在 JR 仓库外");

// 来源、完整集合及清单本身由发行流程核验。两次取件沿用首次记录，不再接受新的摘要。
const sums = readFileSync(join(assets, "SHA256SUMS.txt"), "utf8");
const selected = Array.from(sums.matchAll(/^([a-f0-9]{64})  (just-run-(settings|object-store-access|metrics)-([\w.+-]+)\.tgz)$/gm),
  ([, digest, file, id, version]) => ({ digest, file, id, name: "@just-run/" + id, version }));
assert.deepEqual(selected.map(item => item.id).sort(), ["metrics", "object-store-access", "settings"]);
const packages = await Promise.all(selected.map(async item => {
  const { file, name, version, digest } = item;
  const archive = join(assets, file);
  assert(exactVersion(version) && lstatSync(archive).isFile(), file);
  assert.equal(hash("sha256", readFileSync(archive)), digest, file + " 摘要不符");
  const manifest = await readPackedManifest(archive);
  assert(object(manifest) && typeof manifest.main === "string" && typeof manifest.types === "string", file);
  assert.partialDeepStrictEqual(manifest, { name, version, type: "module" }, file);
  const entry = execFileSync("tar", ["-xOzf", archive, "package/" + manifest.main.slice(2)], {
    env: { PATH: process.env.PATH }, timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
  });
  return { ...item, manifest, main: manifest.main, types: manifest.types, entryHash: hash("sha256", entry) };
}));

function isolated(home: string) {
  return { HOME: home, USERPROFILE: home, JR_HOME: join(home, "jr-home"), TMPDIR: home, PATH: "" };
}

function installEnvironment(root: string) {
  const store = join(root, "store"), cache = join(root, "cache");
  if (offline) {
    const { pnpm_config_store_dir, pnpm_config_cache_dir } = process.env;
    assert(pnpm_config_store_dir && pnpm_config_cache_dir, "离线复跑需专用的预热 store 和 cache");
    cpSync(pnpm_config_store_dir, store, { recursive: true });
    cpSync(pnpm_config_cache_dir, cache, { recursive: true });
  }
  return {
    ...isolated(root), PATH: process.env.PATH, pnpm_config_registry: registry, pnpm_config_offline: String(offline),
    pnpm_config_store_dir: store, pnpm_config_cache_dir: cache,
  };
}

function node(cwd: string, ...args: string[]) {
  return execFileSync(process.execPath, ["--no-global-search-paths", ...args], {
    cwd, env: isolated(cwd), encoding: "utf8", timeout: 60_000, stdio: "pipe",
  }).trim();
}

async function install(dir: string, env: NodeJS.ProcessEnv, items: typeof packages,
  { lock, prod }: { lock?: string; prod?: boolean } = {}) {
  mkdirSync(join(dir, "vendor"), { recursive: true });
  const dependencies = Object.fromEntries(items.map(({ name, file, digest }) => {
    const target = join(dir, "vendor", file);
    copyFileSync(join(assets, file), target);
    assert.equal(hash("sha256", readFileSync(target)), digest, file + " 取件摘要不符");
    return [name, "file:./vendor/" + file];
  }));
  const declaration = JSON.stringify({ ...example, dependencies });
  const manifest = join(dir, "package.json"), lockfile = join(dir, "pnpm-lock.yaml");
  writeFileSync(manifest, declaration);
  if (lock !== undefined) writeFileSync(lockfile, lock);
  const run = await pnpm(dir, env, dir);
  await run(["install", "--ignore-workspace", "--ignore-scripts", ...(prod ? ["--prod"] : []),
    lock === undefined ? "--no-frozen-lockfile" : "--frozen-lockfile"]);
  assert.equal(readFileSync(manifest, "utf8"), declaration, "安装改变了依赖声明");
  const actual = readFileSync(lockfile, "utf8");
  if (lock !== undefined) assert(actual === lock, "冻结恢复改变了锁文件");
  return actual;
}

function checkImports(dir: string, items: typeof packages) {
  for (const { name, manifest, main, entryHash } of items) {
    const root = realpathSync(join(dir, "node_modules", name));
    assert(root.startsWith(join(dir, "node_modules") + sep), name + " 解析到了项目外");
    assert.deepEqual(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), manifest, name);
    const url = node(dir, "--permission", "--allow-fs-read=" + dir, "--input-type=module", "-e", `
      const name = process.argv[1];
      await import(name);
      if (name === "@just-run/settings") {
        for (const part of ["explicit", "layers", "schema"]) await import(name + "/" + part);
      }
      console.log(import.meta.resolve(name));
    `, name);
    const path = fileURLToPath(url);
    assert.equal(path, join(root, main), name + " 实际入口不符");
    assert.equal(hash("sha256", readFileSync(path)), entryHash, name + " 实现与原包不符");
  }
}

// 错误调用只编译，不进入用户示例或部署目录。声明退化成 any 会留下未使用的预期错误。
const typeChecks: Record<string, string> = {
  settings: `
import { createSettings } from "@just-run/settings";
import { createSettings as explicit } from "@just-run/settings/explicit";
import { createSettings as layers } from "@just-run/settings/layers";
import { validateSettingsDeclaration } from "@just-run/settings/schema";
// @ts-expect-error cwd 需要路径
createSettings({ id: "image-demo", fields: { prefix: "inbox" } }, { cwd: 42 });
`,
  "object-store-access": `
import { identify } from "@just-run/object-store-access";
// @ts-expect-error identify 接收原件字节
identify("pixel.png");
`,
  metrics: `
import { writeMetrics } from "@just-run/metrics";
// @ts-expect-error 等锁预算以数字毫秒给出
writeMetrics({ file: "demo.sqlite", timeoutMs: "1" }, () => {});
`,
};

function compile(app: string, items: typeof packages) {
  copyFileSync(join(source, "tsconfig.json"), join(app, "tsconfig.json"));
  writeFileSync(join(app, "negative.mts"), items.map(item => typeChecks[item.id]).join("\n"));
  const inputs = node(app, "node_modules/typescript/bin/tsc", "--listFiles").split(/\r?\n/);
  assert(inputs.includes(join(app, "negative.mts")) && inputs.every(path => realpathSync(path).startsWith(app + sep)));
  for (const { name, types } of items) {
    assert(inputs.includes(realpathSync(join(app, "node_modules", name, types))), name + " 未使用原包声明");
  }
}

async function build(deploy: string, saved?: string) {
  using lab = mkdtempDisposableSync(join(scratch, "jr-build-"));
  const env = installEnvironment(lab.path);
  const app = join(lab.path, "consumer");
  const lock = await install(app, env, packages, { lock: saved });
  for (const file of ["main.mts", "confirm.mts"]) copyFileSync(join(source, file), join(app, file));
  compile(app, packages);
  // 单装只复用首次安装的工具链缓存，不共享项目或 node_modules，避免声明误引另一个包。
  if (saved === undefined) {
    for (const item of packages) {
      const single = join(lab.path, item.id);
      await install(single, env, [item]);
      compile(single, [item]);
      checkImports(single, [item]);
    }
  }
  const prod = join(lab.path, "production");
  await install(prod, env, packages, { lock, prod: true });
  mkdirSync(join(deploy, "dist"), { recursive: true });
  for (const file of ["main.mjs", "confirm.mjs"]) renameSync(join(app, "dist", file), join(deploy, "dist", file));
  for (const file of ["package.json", "node_modules"]) renameSync(join(prod, file), join(deploy, file));
  return lock;
}

async function consume(saved?: string) {
  using host = mkdtempDisposableSync(join(scratch, "jr-host-"));
  const deploy = join(host.path, "app");
  const lock = await build(deploy, saved);
  // 此时项目、vendor、编译器、包存储和构建机 HOME 均已移除。另起进程从不同工作目录运行。
  for (const name of Object.keys(example.devDependencies)) assert(!existsSync(join(deploy, "node_modules", name)));
  checkImports(deploy, packages);
  const cwd = join(host.path, "work");
  mkdirSync(cwd);
  // Settings 需要逐级 lstat 临时目录的祖先。主示例原样运行，不为此授权整个祖先目录。
  const result = JSON.parse(node(cwd, join(deploy, "dist/main.mjs")));
  assert.deepEqual(result, {
    image: { sha256: "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460", size: 68, mediaType: "image/png" },
    bucket: "demo-images", prefix: "previews", source: "directory", rows: [{ prefix: "previews", bytes: 68 }],
  });
  const confirm = () => node(cwd, "--permission", "--allow-fs-read=" + deploy, "--allow-fs-read=" + cwd,
    "--allow-fs-write=" + cwd, join(deploy, "dist/confirm.mjs"));
  assert.deepEqual(JSON.parse(confirm()), { confirmed: 1, links: 1 });
  if (saved !== undefined) {
    const sql = join(deploy, "node_modules/@just-run/object-store-access/index/hit.sql");
    renameSync(sql, join(host.path, "removed.sql"));
    // 只匹配错误信息；堆栈中的压缩源码也可能含有“确认”。
    assert.throws(confirm, { status: 1, stderr: /^Error: .*(确认|索引)/m });
  }
  return lock;
}

const lock = await consume();
await consume(lock);
console.log(process.platform, process.version, offline ? "预热离线恢复" : "空缓存恢复",
  packages.map(({ name, version }) => name + "@" + version).join("、"),
  "单装、冻结恢复、严格类型、搬移运行及缺 SQL 对照通过");
