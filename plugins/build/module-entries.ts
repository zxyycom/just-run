import { object, type Json } from "@just-run/contracts/values";

// 库目录和 pnpm 归档都可能同时声明同名的运行依赖和 peer。只替换交付副本的表。
export function removeInlinedDependencies(pkg: Record<string, unknown>, isInline: (id: string) => boolean) {
  for (const group of ["dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta"]) {
    const table = pkg[group];
    if (object(table)) pkg[group] = Object.fromEntries(Object.entries(table).filter(([id]) => !isInline(id)));
  }
}

// Node 的根入口也可直接写成字符串或条件对象。只选择子路径，不代替 Node 判断加载条件。
export function moduleTable(pkg: Record<string, Json>): Record<string, Json> {
  const value = pkg.exports;
  if (value === undefined) {
    if (typeof pkg.main !== "string" || !pkg.main.trim()) return {};
    return { ".": pkg.main.startsWith("./") ? pkg.main : "./" + pkg.main };
  }
  if (!object(value)) return { ".": value };
  const keys = Object.keys(value);
  if (!keys.length || keys.every(key => key.startsWith("."))) return value;
  if (keys.some(key => key.startsWith("."))) throw new Error("package.json exports：不能混写子路径与条件");
  return { ".": value };
}

function hasTarget(value: Json): boolean {
  if (typeof value === "string") return !/\.d\.[cm]?ts$/.test(value);
  if (Array.isArray(value)) return value.some(hasTarget);
  return object(value) && Object.entries(value).some(([key, child]) => key !== "types" && hasTarget(child));
}

export function selectModules(pkg: Record<string, Json>, entries?: string[]) {
  const table = moduleTable(pkg);
  const names = entries ?? Object.keys(table).filter(key => hasTarget(table[key]));
  for (const name of names) {
    if ((name !== "." && !name.startsWith("./")) || !Object.hasOwn(table, name) || !hasTarget(table[name])) {
      throw new Error("entries.modules：未知入口 " + name);
    }
  }
  return Object.fromEntries(names.map(name => [name, table[name]]));
}
