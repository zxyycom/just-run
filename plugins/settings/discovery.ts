import { realpath } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { regularFile } from "../install/artifact-store.ts";
import { globalDefinition } from "../install/cache.ts";
import { commandDescription } from "../just-run/project/discovery.ts";
import { projectFile } from "../just-run/environment.ts";
import { hasOwnCommands, readProjectDefinition } from "../project/manifest.ts";
import type { Json } from "../../packages/runtime/core/model.ts";
import { listProjectSettings, type Entry } from "../project/loader.ts";
import { commandOrigin } from "../cli/tree.ts";
import { identifySettings, inlineSettingsDeclaration, settingsProviderKey, type SettingsSource } from "../declarations/settings.ts";

type Cli = Extract<Entry, { kind: "cli" }>;
type Provider = { id: string; source: SettingsSource; location: string; names: Set<string> };

// 以选中的提供方位置和版本区分声明；同一来源的多个公开入口只登记一次。
async function providers(project?: string) {
  const file = await projectFile(project).catch(() => {
    throw new Error("无法定位命令环境，请检查 --project 目录及 jr.yaml");
  });
  const found = new Map<string, Provider>();
  const paths = new Map<string, Promise<string>>();
  function canonical(path: string) {
    let resolved = paths.get(path);
    if (!resolved) paths.set(path, resolved = realpath(path).catch(() => path));
    return resolved;
  }
  const descriptions = new Map<string, Awaited<ReturnType<typeof commandDescription>>>();
  async function sourceFor(item: Cli, released: boolean): Promise<SettingsSource | undefined> {
    if (item.tree || !/\.mjs$/i.test(item.entry)) return item.settings;
    try {
      const { entry } = item;
      const name = item.exportName ?? item.name;
      const key = JSON.stringify([entry, name, item.project, item.version]);
      if (!descriptions.has(key)) {
        descriptions.set(key, await regularFile(entry) ? await commandDescription(entry, name, [], item) : undefined);
      }
      const data = descriptions.get(key);
      if (!data) return item.settings;
      const source = data.settings;
      const local = item.settings;
      if (source && local?.file && source.version === local.version) {
        // 源码认实际声明位置；发行安装会搬移清单，由被选中的发行清单核对自有内联声明。
        if (source.provider === settingsProviderKey(await canonical(local.file))) return local;
        if (released && data.tree[commandOrigin]?.alias === undefined
          && isDeepStrictEqual(source.value, local.value)) return local;
      }
      return source;
    } catch {
      throw new Error("无法读取设置声明，请核对制品版本及公开描述，必要时重新安装");
    }
  }

  async function add(source: SettingsSource | undefined, name?: string, artifact?: Cli) {
    if (!source) return;
    const path = source.file ?? artifact?.entry;
    if (!path) throw new Error("设置声明缺少来源");
    const location = await canonical(path);
    // 内联来源键只在所选的制品清单内合并；旧制品没有键，按实际启动入口保守区分。
    const key = JSON.stringify(source.file
      ? ["manifest", location, source.version]
      : artifact && source.provider
        ? ["embedded", await canonical(artifact.manifest), source.provider, source.version]
        : ["legacy", location, artifact?.exportName ?? artifact?.name, source.version]);
    let provider = found.get(key);
    if (!provider) {
      const identified = identifySettings(source);
      provider = { id: identified.value.id, source: identified, location, names: new Set() };
      found.set(key, provider);
    } else if (source.provider && !isDeepStrictEqual(source.value, provider.source.value)) {
      throw new Error("同一制品提供方有不同设置声明，请重新构建或安装");
    }
    if (name) provider.names.add(name);
  }

  const owner = await (file ? readProjectDefinition(file) : globalDefinition()).catch(() => {
    throw new Error("无法读取命令环境，请检查项目清单");
  });
  if (!owner) return [];
  const { declarations, commands, releases } = await listProjectSettings(owner, {
    globalCommands: !file && !hasOwnCommands(owner),
  }).catch(() => {
    throw new Error("无法发现设置提供方，请检查项目清单、公开入口及依赖安装状态");
  });
  for (const { source, alias } of declarations) await add(source, alias);
  for (const item of commands) {
    await add(await sourceFor(item, releases.has(item.manifest)), item.name, item);
  }
  return [...found.values()];
}

export async function listSettings(project?: string): Promise<{ id: string; version: string; source: string; names: string[] }[]> {
  return (await providers(project)).map(({ id, source, location, names }) => ({
    id, version: source.version, source: location, names: [...names],
  }));
}

export async function findSettings(name: string, project?: string): Promise<Record<string, Json>> {
  const all = await providers(project);
  const matches = all.filter(({ id, names }) => names.has(name) || id === name);
  if (!matches.length) throw new Error("当前环境未发现该设置，请用 settings list 核对标识或挂载名");
  if (matches.length !== 1) throw new Error("设置目标不唯一，请检查 settings list 中的来源及挂载名");
  const [match] = matches;
  if (all.some(provider => provider !== match && provider.id === match.id)) {
    throw new Error("多个来源使用同一 settings.id，无法安全管理；请先消除冲突");
  }
  return inlineSettingsDeclaration(match.source);
}

export async function sharedSettingsDeclarations(project?: string): Promise<Record<string, Json>[]> {
  return (await providers(project)).map(({ source }) => inlineSettingsDeclaration(source));
}
