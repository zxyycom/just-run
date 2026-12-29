import { hash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkDirectory, regularFile } from "@just-run/paths";
import { directory } from "@just-run/sources/cache";
import { selectDependency } from "@just-run/sources/resolve";
import { checkArtifactPaths, installedManifest, locked, type Pin } from "@just-run/sources/release";
import { isPackageRef } from "@just-run/sources/references";
import { manifestState } from "@just-run/install/state";
import { readText } from "@just-run/paths/text";
import type { Json } from "@just-run/contracts";
import { expandManifest } from "@just-run/dsl";
import { parseRequest } from "@just-run/dsl/document";
import type { FullManifest } from "@just-run/declarations/manifest";

// 沿用 JR 选版和只读制品校验。交付的是已锁定的实现，不携带发行源地址或整份作者缓存。
async function snapshot(pin: Pin, dest: string) {
  const { artifacts, platform, plugins } = pin;
  const root = directory(pin);
  const children = Object.entries(plugins).map(([alias, pin]) => ({
    alias, pin, path: ".dependencies/" + hash("sha256", alias),
  }));
  // 子目录是另一份快照的归属边界。和生成的记录一起按发行制品的路径规则排除占用。
  checkArtifactPaths([...Object.keys(artifacts), "release.json", ...children.map(child => child.path)]);
  const files: Record<string, string> = Object.create(null);
  await mkdir(dest, { recursive: true });
  for (const [name, spec] of Object.entries(artifacts)) {
    const file = join(root, name);
    await checkDirectory(dirname(file), root);
    if (!await regularFile(file)) throw new Error(name + "：缺少已锁定的发行制品");
    const bytes = await readFile(file);
    if (hash("sha256", bytes) !== spec.sha256) throw new Error(name + "：发行制品摘要不符");
    const output = join(dest, name);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, bytes, { flag: "wx" });
    files[name] = spec.sha256;
  }
  const sources: Record<string, string> = Object.create(null);
  for (const child of children) {
    await snapshot(child.pin, join(dest, child.path));
    sources[child.alias] = "./" + child.path + "/jr.yaml";
  }
  const resources = new Set(Object.keys(files));
  for (const entries of [pin.exports.actions, pin.exports.cli]) {
    for (const entry of Object.values(entries ?? {})) {
      const ref = typeof entry === "string" ? entry : entry.module;
      resources.delete(ref.split("#")[0].replace(/^\.\//, ""));
    }
  }
  const manifest = JSON.stringify({ ...installedManifest(pin, sources), resources: [...resources] });
  const file = join(dest, "jr.yaml");
  // 快照的依赖地址和资源表不同于缓存，按内联发行声明检查最终文本。
  try { expandManifest(parseRequest(manifest, "yaml")); }
  catch (cause) {
    const reason = cause instanceof Error ? cause.message : "格式错误";
    throw new Error("无法生成发行快照清单 " + file + "：" + reason, { cause });
  }
  await writeFile(file, manifest, { flag: "wx" });
  await writeFile(join(dest, "release.json"), JSON.stringify({ name: pin.name, version: pin.version, platform, files }) + "\n", { flag: "wx" });
}

function retainsSource(value: Json, sources: ReadonlySet<string>): boolean {
  if (typeof value === "string") return sources.has(value);
  return value !== null && typeof value === "object" && Object.values(value).some(v => retainsSource(v, sources));
}

export async function stageReleases(sourceDir: string, target: string, delivery?: FullManifest) {
  const lock = join(sourceDir, "jr.lock");
  const originalLock = await readText(lock);
  if (originalLock === undefined) return;
  const saved = locked(originalLock, lock);
  if ("source" in saved) throw new Error(lock + "：请选择使用方项目而非发行制品目录");
  const lockedAliases = Object.keys(saved.plugins);
  if (!lockedAliases.length) return;
  const file = join(sourceDir, "jr.yaml");
  const original = await readText(file);
  if (original === undefined) throw new Error(file + "：缺少根项目清单");
  const state = await manifestState(file, original);
  const selected: { pin: Pin; path: string }[] = [];
  const aliases = new Set<string>();
  const sources = new Set<string>();
  for (const alias of lockedAliases) {
    const ref = state.refs[alias];
    if (!ref || isPackageRef(ref)) throw new Error(lock + "：未声明或冲突的发行依赖 " + alias);
    if (delivery && !Object.hasOwn(delivery.plugins, alias)) {
      state.change(alias);
      continue;
    }
    const { pin } = await selectDependency(file, alias, ref);
    if (!pin) throw new Error(lock + "：缺少 " + alias + " 的锁定版本");
    const path = ".jr-releases/" + hash("sha256", alias);
    selected.push({ pin, path });
    aliases.add(alias);
    sources.add(pin.source);
    if (typeof ref === "string") sources.add(ref);
    state.change(alias, "./" + path + "/jr.yaml");
  }
  const { next } = await state.render();
  if (!next) throw new Error(file + "：无法生成部署清单");
  // 保留普通 defs 等声明，但不能把改写后的别名不再使用的发行地址一起交付。
  if (sources.size && retainsSource(parseRequest(next, "yaml"), sources)) {
    throw new Error(file + "：部署清单仍保留发行来源；请在 plugins 中直接声明发行依赖并移除残留引用");
  }
  for (const { pin, path } of selected) await snapshot(pin, join(target, path));
  if (await readText(lock) !== originalLock || await readText(file) !== original) {
    throw new Error(file + "：打包期间根清单或锁已变化，请重试");
  }
  return { aliases, manifest: next };
}
