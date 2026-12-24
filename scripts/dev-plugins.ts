import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");

// 根安装前也要读取清单，因此这里仅依赖 Node。没有独立包清单的 JR 模块始终随主线检查。
export function developmentPlugins(names: string[] = []) {
  const file = join(root, "scripts/dev-plugins.json");
  const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(manifest) || !manifest.every((name): name is string => typeof name === "string")
    || new Set(manifest).size !== manifest.length) {
    throw new Error(file + "：需要不重复的插件目录名数组");
  }
  const defaults = manifest;
  const plugins = join(root, "plugins");
  const available = new Set(readdirSync(plugins, { withFileTypes: true })
    .filter(dir => dir.isDirectory() && existsSync(join(plugins, dir.name, "package.json")))
    .map(dir => dir.name));
  const selected = new Set<string>([...defaults, ...names]);
  for (const name of selected) {
    if (!available.has(name)) throw new Error("找不到独立插件 " + name + "，请提供 plugins 下有 package.json 的目录名");
  }
  const optional = [...available].filter(name => !defaults.includes(name));
  return { defaults, optional, selected: [...selected] };
}

export function readPluginPreparation(directory: string) {
  const file = join(directory, "package.json");
  const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(file + "：需要包清单对象");
  }
  function names(field: string) {
    const value = (manifest as Record<string, unknown>)[field];
    if (value === undefined) return [];
    if (!value || typeof value !== "object" || Array.isArray(value)
      || !Object.values(value).every(item => typeof item === "string")) {
      throw new Error(file + "：" + field + " 需要字符串值的对象");
    }
    return Object.keys(value);
  }
  const local = names("dependencies");
  const development = names("devDependencies");
  const optional = names("optionalDependencies");
  return {
    requiredDependencies: [...new Set([...local.filter(name => !optional.includes(name)), ...development])],
    hasDependencies: local.length + development.length + optional.length + names("peerDependencies").length > 0,
    hasSetupHook: names("scripts").includes("setup:dev"),
  };
}
