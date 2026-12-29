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
import { checkInlineManifest } from "@just-run/dsl";
import { parseRequest } from "@just-run/dsl/document";
import type { FullManifest } from "@just-run/declarations/manifest";

// 沿用 JR 选版和只读制品校验。交付的是已锁定的实现，不携带发行源地址或整份作者缓存。
async function snapshot(pin: Pin, dest: string) {
  const { artifacts, platform, plugins } = pin;
  const paths = Object.keys(artifacts);
  const outputs = [...paths, "release.json"];
  const children: { pin: Pin; path: string }[] = [];
  const sources: Record<string, string> = Object.create(null);
  for (const [alias, child] of Object.entries(plugins)) {
    const path = ".dependencies/" + hash("sha256", alias);
    outputs.push(path);
    children.push({ pin: child, path });
    sources[alias] = "./" + path + "/jr.yaml";
  }
  // 子目录是另一份快照的归属边界。和生成的记录一起按发行制品的路径规则排除占用。
  checkArtifactPaths(outputs);
  const resources = new Set(paths);
  for (const entries of [pin.exports.actions, pin.exports.cli]) {
    for (const entry of Object.values(entries ?? {})) {
      const ref = typeof entry === "string" ? entry : entry.module;
      resources.delete(ref.split("#")[0].replace(/^\.\//, ""));
    }
  }
  // 快照会改写依赖地址、补入资源表。复制制品前即可按最终文本验收。
  const manifest = JSON.stringify({ ...installedManifest(pin, sources), resources: [...resources] });
  const file = join(dest, "jr.yaml");
  checkInlineManifest(manifest, "无法生成发行快照清单 " + file);

  const root = directory(pin);
  const files: Record<string, string> = Object.create(null);
  await mkdir(dest, { recursive: true });
  for (const name of paths) {
    const source = join(root, name);
    await checkDirectory(dirname(source), root);
    if (!await regularFile(source)) throw new Error(name + "：缺少已锁定的发行制品");
    const bytes = await readFile(source);
    const spec = artifacts[name];
    if (hash("sha256", bytes) !== spec.sha256) throw new Error(name + "：发行制品摘要不符");
    const output = join(dest, name);
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, bytes, { flag: "wx" });
    files[name] = spec.sha256;
  }
  for (const child of children) await snapshot(child.pin, join(dest, child.path));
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
  const { next, definition } = await state.render();
  if (!next) throw new Error(file + "：无法生成部署清单");
  // 保留普通 defs 等声明，但不能把改写后的别名不再使用的发行地址一起交付。
  if (sources.size && retainsSource(parseRequest(next, "yaml"), sources)) {
    throw new Error(file + "：部署清单仍保留发行来源；请在 plugins 中直接声明发行依赖并移除残留引用");
  }
  for (const { pin, path } of selected) await snapshot(pin, join(target, path));
  if (await readText(lock) !== originalLock || await readText(file) !== original) {
    throw new Error(file + "：打包期间根清单或锁已变化，请重试");
  }
  return { aliases, manifest: next, definition };
}
