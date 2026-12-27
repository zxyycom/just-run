import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isStringArray, object } from "../plugins/contracts/values.ts";

export const root = resolve(import.meta.dirname, "..");

// 根安装前也要读取清单，不能依赖尚未安装的包。
function readManifest(file: string): unknown {
  const text = readFileSync(file, "utf8");
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error(file + "：请检查清单的 JSON 语法", { cause });
  }
}

// 没有独立包清单的 JR 模块始终随主线检查。
export function developmentPlugins(names: string[] = []) {
  const file = join(root, "scripts/dev-plugins.json");
  const defaults = readManifest(file);
  if (!isStringArray(defaults) || new Set(defaults).size !== defaults.length) {
    throw new Error(file + "：需要不重复的插件目录名数组");
  }
  const plugins = join(root, "plugins");
  const available = new Set<string>();
  const ignored = new Set(["node_modules", "bower_components", "jspm_packages", ".local", "dist"]);
  function discover(directory: string, prefix = "") {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || ignored.has(entry.name)) continue;
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      const path = join(directory, entry.name);
      if (existsSync(join(path, "package.json"))) available.add(name);
      else if (!existsSync(join(path, "jr.yaml"))) discover(path, name);
    }
  }
  discover(plugins);
  const requested = [...new Set(names)];
  const selected = new Set([...defaults, ...requested]);
  for (const name of selected) {
    if (!available.has(name)) throw new Error("找不到独立插件 " + name + "，请提供 plugins 下有 package.json 的目录名");
  }
  const excluded = [...available].filter(name => !selected.has(name));
  return { defaults, requested, excluded };
}

export function readPluginPreparation(directory: string) {
  const file = join(directory, "package.json");
  const manifest = readManifest(file);
  if (!object(manifest)) throw new Error(file + "：需要包清单对象");
  const names = (field: string) => {
    const value = manifest[field];
    if (value === undefined) return [];
    if (!object(value) || !isStringArray(Object.values(value))) {
      throw new Error(file + "：" + field + " 需要字符串值的对象");
    }
    return Object.keys(value);
  };
  const optional = new Set(names("optionalDependencies"));
  const required = new Set(names("dependencies").filter(name => !optional.has(name)));
  for (const name of names("devDependencies")) required.add(name);
  const peers = names("peerDependencies");
  const meta = manifest.peerDependenciesMeta;
  for (const name of peers) {
    const peer = object(meta) ? meta[name] : undefined;
    if (!object(peer) || peer.optional !== true) required.add(name);
  }
  return {
    requiredDependencies: required,
    requiresLock: required.size > 0 || optional.size > 0 || peers.length > 0,
    hasSetupHook: names("scripts").includes("setup:dev"),
  };
}
