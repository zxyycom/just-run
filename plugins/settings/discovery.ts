import { regularFile } from "../../src/artifact-store.ts";
import { commandDescription, discoverEntries } from "../../src/discovery.ts";
import { projectFile } from "../../src/environment.ts";
import type { Json } from "../../src/model.ts";
import type { Entry } from "../../src/project.ts";
import { inlineSettingsDeclaration, settingsId, type SettingsSource } from "../declarations/settings.ts";

async function sourceFor(item: Extract<Entry, { kind: "cli" }>) {
  if (item.tree || !/\.mjs$/i.test(item.entry)) return item.settings;
  try {
    if (!await regularFile(item.entry)) return item.settings;
    const data = await commandDescription(item.entry, item.exportName ?? item.name, [], item);
    // 已构建的改挂入口即使没有设置，也不能改用外层项目的声明。
    return data ? data.settings : item.settings;
  } catch {
    throw new Error("无法读取设置声明，请核对制品版本及公开描述，必要时重新安装");
  }
}

// 与 plugin info 共用环境、可见性和选版；只查 CLI，不能为了设置去解析同名动作。
async function providers(project?: string, name?: string) {
  // 清单、路径和解析错误可能包含原文。不要把未校验的输入带到终端。
  const file = await projectFile(project).catch(() => {
    throw new Error("无法定位命令环境，请检查 --project 目录及 jr.yaml");
  });
  const { entries } = await discoverEntries(file, undefined, name, "cli").catch(() => {
    throw new Error("无法唯一定位公开命令，请检查清单、命令重名及依赖安装状态");
  });
  const found = new Map<string, SettingsSource>();
  for (const item of entries) {
    if (item.kind !== "cli") continue;
    const source = await sourceFor(item);
    if (source) found.set(item.name, source);
  }
  return found;
}

export async function listSettings(project?: string): Promise<{ name: string; id: string; version: string }[]> {
  return Array.from(await providers(project), ([name, { value, version }]) => ({ name, id: settingsId(value), version }));
}

export async function findSettings(name: string, project?: string): Promise<Record<string, Json>> {
  const source = (await providers(project, name)).get(name);
  if (!source) throw new Error("当前命令环境未公开该命令的设置，请用 settings list 核对挂载名");
  return inlineSettingsDeclaration(source);
}
