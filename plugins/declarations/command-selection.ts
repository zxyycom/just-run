import { commandReference } from "@just-run/cli/mounts";
import { commandPath, isInlineCommand } from "@just-run/cli/syntax";
import type { CommandSource } from "./manifest.ts";
import { object, type Json } from "@just-run/contracts/values";

type Mount = { names?: Set<string>; pointers: Set<string> };

function commandSelection(file: string, names?: Set<string>) {
  const imports = new Map<string, Mount>();
  function need(alias: string): Mount {
    const prior = imports.get(alias);
    if (prior) return prior;
    const mount = { names: new Set<string>(), pointers: new Set<string>() };
    imports.set(alias, mount);
    return mount;
  }

  function visit(value: Json) {
    const ref = commandReference(value);
    if (ref) {
      const mount = need(ref.alias);
      if (ref.pointer === undefined) mount.names?.add(ref.name);
      else mount.pointers.add(ref.pointer);
      return;
    }
    if (!object(value)) return;
    if (value.commands !== undefined) table(value.commands, false);
    else if (value.call === undefined) {
      for (const [key, child] of Object.entries(value)) if (isInlineCommand(key)) visit(child);
    }
  }

  function table(value: Json, top: boolean): Json {
    if (typeof value === "string" && value.endsWith("#cli")) {
      const mount = need(value.slice(0, -4));
      // 顶层通配转导只需排除同名；子命令整组挂载需要保留该组的全部帮助和碰撞检查。
      if (top && names) for (const name of names) mount.names?.add(name);
      else mount.names = undefined;
    } else if (object(value)) {
      if (Array.isArray(value.$merge)) return { $merge: value.$merge.map(part => table(part, top)) };
      const entries: [string, Json][] = [];
      for (const key of Object.keys(value)) {
        const path = top ? commandPath(key, file + " exports.cli") : undefined;
        if (path && names && !names.has(path.words[0])) continue;
        const child = value[key];
        entries.push([key, child]);
        // 只有独立的顶层入口能声明脚本；子树中的 module、native 可以是命令名。
        if (path?.words.length === 1 && !path.syntax && object(child) && ("module" in child || "native" in child)) continue;
        visit(child);
      }
      return Object.fromEntries(entries);
    }
    return value;
  }
  return { table, visit, imports };
}

// 片段按子树解释，不能当作一张新的顶层命令表。
export function fragmentImports(file: string, fragment: Json) {
  const { visit, imports } = commandSelection(file);
  visit(fragment);
  return imports;
}

// 只裁剪导出表，选中的树仍完整交给命令插件解释（包括别名、参数冲突和逐级帮助）。
export function selectCommands(
  { cli, file }: Pick<CommandSource, "cli" | "file">, names?: Set<string>, fragments?: Map<string, Json>,
) {
  const { table, visit, imports } = commandSelection(file, names);
  if (fragments) for (const fragment of fragments.values()) visit(fragment);
  const selected = names?.size === 0 ? {} : table(cli, true);
  if (!object(selected)) throw new Error(file + " exports.cli：需要命令表");
  return { cli: selected, imports };
}
