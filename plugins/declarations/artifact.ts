import { open, type FileHandle } from "node:fs/promises";
import { commandPath } from "@just-run/cli/syntax";
import { commandOrigin, type Declaration } from "@just-run/cli/tree";
import type { SettingsSource } from "./settings.ts";
import { asJson } from "@just-run/contracts/json";
import { exampleFields } from "@just-run/sources/metadata";
import { checkArtifactPaths, hostVersion, splitDocs } from "@just-run/sources/release";
import type { FullManifest } from "./manifest.ts";
import { text, isStringArray, object } from "@just-run/contracts/values";
import { maxDocumentBytes } from "@just-run/dsl/document";

export type BindingSource = {
  kind: "action" | "module" | "request";
  provider: string;
  version: string;
  action?: string;
};

export function publicAction(owner: Pick<FullManifest, "name" | "version"> & { actions: object }, name: string): BindingSource {
  return {
    kind: "action", provider: owner.name, version: owner.version,
    action: Object.hasOwn(owner.actions, name) ? name : undefined,
  };
}

// 输入已经由 mountCommands 展开、校验。这里只按字面词分层，不解释参数、模板或调用目标。
// 同一路径可能同时有分组和默认签名；保留两者，避免默认调用的选项传给子命令。
type Layer = {
  group?: Declaration;
  action?: Declaration;
  syntax?: string;
  children: Map<string, Layer>;
};

export function layers(tree: Declaration) {
  const root: Layer = { children: new Map() };
  function visit(node: Layer, spec: Declaration, syntax: string) {
    if (spec.call !== undefined) {
      node.action = spec;
      node.syntax = syntax;
    }
    if (!object(spec.commands)) return;
    node.group = spec;
    for (const [key, sub] of Object.entries(spec.commands)) {
      if (!object(sub)) throw new Error(key + "：缺少展开的命令声明");
      const parts = commandPath(key, key);
      let child = node;
      for (const word of parts.words) {
        let next = child.children.get(word);
        if (!next) {
          next = { children: new Map() };
          child.children.set(word, next);
        }
        child = next;
      }
      visit(child, sub, parts.syntax);
    }
  }
  visit(root, tree, "");
  return root;
}

export function aliases(node: Layer) {
  const result: string[] = [];
  for (const spec of new Set([node.group, node.action])) {
    const names = spec?.aliases ?? spec?.alias;
    if (typeof names === "string") result.push(names);
    else if (isStringArray(names)) result.push(...names);
  }
  return result;
}

export function selectedTarget(tree: Declaration, path: string[]) {
  let node = layers(tree);
  for (const word of path) {
    const child = node.children.get(word) ?? [...node.children.values()].find(item => aliases(item).includes(word));
    if (!child) return;
    node = child;
  }
  return typeof node.action?.call === "string" ? node.action.call : undefined;
}

export const marker = "//JR-DESCRIPTION:1:";
export const digits = 12;

export function checkLayerSize(size: number, file: string) {
  if (size > 8 * maxDocumentBytes) throw new Error(file + "：单层公开描述超过 8 MiB");
}

// 旧版尾标中的发布方、声明方与实际绑定分别保存，不能从根记录推断后两者。
function providerName(value: Record<string, unknown>, at: string) {
  if (Object.hasOwn(value, "provider") && Object.hasOwn(value, "project")) throw new Error(at);
  return text(Object.hasOwn(value, "provider") ? value.provider : value.project, at);
}

function origin(value: unknown, at: string) {
  if (!object(value)) throw new Error(at);
  const { version, name, alias } = value;
  return { provider: providerName(value, at), version: text(version, at), name: text(name, at),
    alias: alias === undefined ? undefined : text(alias, at) };
}

function bindingSource(value: unknown, at: string): BindingSource | undefined {
  if (value === undefined) return;
  if (!object(value)) throw new Error(at);
  const { kind, version, action } = value;
  if (kind !== "module" && kind !== "request" && kind !== "action") throw new Error(at);
  return { kind, provider: providerName(value, at), version: text(version, at),
    action: action === undefined ? undefined : text(action, at) };
}

// 定长尾标定位根记录。子记录偏移相对描述区起点；不 import 制品，不信任旁边的旧 build.json。
async function readRoot(file: string, handle: FileHandle) {
  const stat = await handle.stat();
  if (!stat.isFile()) throw new Error(file + "：需要普通制品文件");
  const end = stat.size - marker.length - digits * 2 - 1;
  if (end < 0) return;
  const invalid = file + "：公开描述损坏，请重新构建或安装";
  let bytes = 0;
  let records = 0;
  async function read(start: number, size: number) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || start < 0 || size < 1 || start + size > stat.size) {
      throw new Error(invalid);
    }
    checkLayerSize(size, file);
    const data = Buffer.allocUnsafe(size);
    for (let offset = 0; offset < size;) {
      const { bytesRead } = await handle.read(data, offset, size - offset, start + offset);
      if (!bytesRead) throw new Error(invalid);
      offset += bytesRead;
    }
    bytes += size;
    return data.toString("utf8");
  }
  const trailer = await read(end, stat.size - end);
  if (!trailer.startsWith(marker)) return;
  if (!/^\d+\n$/.test(trailer.slice(marker.length))) throw new Error(invalid);
  const start = end - Number(trailer.slice(marker.length, marker.length + digits));
  const length = Number(trailer.slice(-digits - 1, -1));
  if (start < 0 || !Number.isSafeInteger(start)) throw new Error(invalid);
  let limit = end;
  async function record(offset: unknown, size: unknown) {
    if (typeof offset !== "number" || typeof size !== "number" || offset < 0 || start + offset + size > limit) {
      throw new Error(invalid);
    }
    limit = start + offset;
    const line = await read(limit, size);
    records++;
    if (!line.startsWith("//")) throw new Error(invalid);
    let value: unknown;
    try {
      value = JSON.parse(line.slice(2));
    } catch {
      throw new Error(invalid);
    }
    if (!object(value)) throw new Error(invalid);
    return value;
  }

  const root = await record(end - start - length, length);
  const publisher = { provider: providerName(root, invalid), version: text(root.version, invalid) };
  return { root, publisher, invalid, record, usage: () => ({ bytes, records, total: stat.size - start }) };
}

// 启动只认制品的发布方，不选择挂载入口、展开命令或遍历资源。
export async function readArtifactRuntime(file: string) {
  await using handle = await open(file, "r");
  const root = await readRoot(file, handle);
  if (root) return hostVersion(root.publisher.provider, root.publisher.version);
}

export async function readDescription(
  file: string, name: string, path: string[], selected?: { provider: string; version: string },
) {
  await using handle = await open(file, "r");
  const description = await readRoot(file, handle);
  if (!description) return;
  const { root, publisher: { provider, version }, invalid, record, usage } = description;
  const { entries, resources } = root;
  if (!object(entries) || !isStringArray(resources)) throw new Error(invalid);
  checkArtifactPaths(resources);
  if (root.docs !== undefined) {
    const { fragment } = splitDocs(root.docs, file + " docs");
    if (object(root.documentation) && root.documentation.fragment !== undefined && root.documentation.fragment !== fragment) {
      throw new Error(file + "：制品文档章节与 docs 不符");
    }
  }
  if (!Object.hasOwn(entries, name)) throw new Error(file + "：找不到启动入口 " + name + "，可选：" + Object.keys(entries).join("、"));
  const entry = entries[name];
  const declaration = origin(entry, invalid);
  let settings: SettingsSource | undefined;
  if (object(entry) && entry.settings !== undefined) {
    const provider = entry.settingsProvider;
    if (provider !== undefined && (typeof provider !== "string" || !/^[0-9a-f]{64}$/.test(provider))) {
      throw new Error(invalid);
    }
    settings = { version: declaration.version, value: asJson(entry.settings, invalid), provider };
  }
  if (selected && (selected.provider !== provider || selected.version !== version)) {
    throw new Error(file + "：制品 " + provider + "@" + version + " 与所选 "
      + selected.provider + "@" + selected.version + " 不一致，请重新安装");
  }
  let binding: BindingSource | undefined;

  // 只恢复所选路径，兄弟节点只含摘要。真实参数合并、别名、示例及展示仍交给 describeCommand。
  async function expand(layer: Record<string, unknown>, depth: number): Promise<Declaration> {
    const { group, action, syntax, children } = layer;
    if (!Array.isArray(children) || group !== undefined && !object(group)) throw new Error(invalid);
    const spec: Declaration = { ...group };
    if (depth === 0) spec[commandOrigin] = declaration;
    else if (layer.origin !== undefined) spec[commandOrigin] = origin(layer.origin, invalid);
    const commands: Record<string, Declaration> = Object.create(null);
    if (action !== undefined) {
      if (!object(action) || typeof syntax !== "string") throw new Error(invalid);
      commands[syntax] = action;
    }
    const word = path[depth];
    let found = false;
    for (const child of children) {
      if (!object(child) || typeof child.name !== "string" || !isStringArray(child.aliases)) throw new Error(invalid);
      if (word !== undefined && (word === child.name || child.aliases.includes(word))) {
        if (found) throw new Error(invalid);
        found = true;
        commands[child.name] = await expand(await record(child.offset, child.size), depth + 1);
      } else {
        commands[child.name] = { call: "_", aliases: child.aliases, description: child.description };
      }
    }
    if (word !== undefined && !found) throw new Error(name + "@" + version + " " + path.join(" ") + "：找不到子命令 " + word);
    if (word === undefined) binding = bindingSource(layer.binding, invalid);
    return { ...spec, commands };
  }
  const tree = await expand(root, 0);
  const invokedAs = Object.keys(entries).length > 1 && root.defaultCli !== name ? name : undefined;
  return { tree, provider, version, resources, documentation: root.documentation, binding, invokedAs, settings, ...exampleFields(root, invalid), ...usage(),
    defaultCli: root.defaultCli === undefined ? undefined : text(root.defaultCli, invalid),
    defaultAction: root.defaultAction === undefined ? undefined : text(root.defaultAction, invalid) };
}
