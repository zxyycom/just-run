import { realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { regularFile } from "@just-run/paths";
import { launcher, quoteArg } from "@just-run/cli/invocation";
import { describe, manifestDetails, publishedEntries, summary } from "@just-run/declarations/describe";
import { artifactDocumentation, describeManifest } from "@just-run/declarations";
import { installedDocumentation, verifyCachedCommand } from "@just-run/declarations/documentation";
import { readDependencies } from "@just-run/sources/dependencies";
import { cachedManifestPin, globalFile, sourceReleases } from "@just-run/sources/cache";
import { publicAction, readDescription as commandDescription, selectedTarget } from "@just-run/declarations/artifact";
import type { Pin } from "@just-run/sources/release";
import { sameLocation } from "@just-run/paths/location";
import { isPackageRef, registryName } from "@just-run/sources/references";
import {
  entryReader, hasOwnCommands, pluginSummary, readActions, readCommands, readGlobal, readOverview,
  type ActionSource, type CommandSource,
} from "@just-run/declarations/manifest";
import { isStringArray, object, text, type Json } from "@just-run/contracts/values";
import { entryFields, expandFields } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import { browseSource, findDependencySource, selectDependency, verifyDependencyEntry, type ResolvedDependency } from "@just-run/sources/resolve";
import { commandDeclaration, entrySummaries, listEntries, recordCommandRuntime, type Entry as DiscoveredEntry } from "@just-run/declarations/discovery";
import { locateAction } from "@just-run/declarations/resolution";
import { commandTarget } from "@just-run/cli/mounts";
import { checkAliasVersion, localLauncher } from "./target.ts";

export async function dependencyCommands(
  definition: Pick<CommandSource, "file" | "refs" | "runtime">, alias: string, target?: string, version?: string,
) {
  if (!Object.hasOwn(definition.refs, alias)) throw new Error(definition.file + "：找不到项目依赖：" + alias);
  return sourceCommands(definition, await selectDependency(definition.file, alias, definition.refs[alias], version), target);
}

// 按别名和全局原名分派都没有显式挂载节点，仍需让返回的命令保留使用方要求。
async function sourceCommands(
  owner: Pick<CommandSource, "file" | "runtime">, source: ResolvedDependency, target?: string, mode?: "browse",
) {
  const dependency = await readCommands(source.file, source.doc);
  const entries = (await listEntries(dependency, undefined, target, "cli", mode)).filter(entry => entry.kind === "cli");
  if (owner.runtime) for (const entry of entries) recordCommandRuntime(owner, entry);
  return entries;
}

// 同一次发现同时决定可见入口和默认命令，避免详情与实际分派使用不同的根。
export async function discoverEntries(
  file?: CommandSource | ActionSource | string, version?: string, target?: string, kind?: DiscoveredEntry["kind"], mode?: "browse",
) {
  const read = entryReader(kind, target, mode);
  const definition = typeof file === "string" ? await read(file) : file ?? await readGlobal<CommandSource | ActionSource>(read);
  if (definition && (file || kind === "action" || "cli" in definition && hasOwnCommands(definition))) {
    const entries = await listEntries(definition, version, target, kind, mode);
    return { entries, defaultCli: "cli" in definition ? definition.defaultCli : undefined };
  }
  if (version !== undefined) throw new Error("--version 需要项目依赖，请在项目目录中调用 jr，查询入口可指定 --in <目录>");
  if (!definition) return { entries: [] };
  // 全局工具使用公开命令名。按声明选取源码或锁定的制品，不能只枚举锁里的发行项。
  const commands = new Map<string, DiscoveredEntry>();
  const find = mode ? browseSource(definition.file) : findDependencySource.bind(null, definition.file);
  let provider: ResolvedDependency | undefined;
  for (const [alias, ref] of Object.entries(definition.refs)) {
    const selected = await find(alias, ref);
    if (!selected) continue;
    for (const entry of await sourceCommands(definition, selected, target, mode)) {
      if (commands.has(entry.name)) throw new Error(definition.file + "：全局命令重名 " + entry.name);
      commands.set(entry.name, entry);
      if (target !== undefined) provider = selected;
    }
  }
  if (mode && provider && target !== undefined) await verifyDependencyEntry(provider, "cli", target);
  return { entries: [...commands.values()] };
}

export async function discover(file?: CommandSource | string, version?: string, command?: string) {
  return (await discoverEntries(file, version, command, command === undefined ? undefined : "cli")).entries;
}

function releaseSummary({ name, version, runtime, description, source, sourceName }: Pin) {
  return { name, version, ...(runtime && { runtime }), description: description ?? "", source: sourceName ?? source };
}

type Query = {
  name?: string; source?: string; version?: string; launcher?: string;
  from?: string; kind?: string; path?: string; artifact?: string;
  expected?: { file: string; provider: string; projectVersion: string; version: string; declaration?: ReturnType<typeof commandDeclaration> };
};

// 入口可以另有版本。先核对本次选中的项目，再在取得目标入口时核对它自己的版本。
function checkProject(expected: NonNullable<Query["expected"]>, selected?: Pick<CommandSource, "file" | "name" | "version">) {
  if (selected && sameLocation(expected.file, selected.file)
    && expected.provider === selected.name && expected.projectVersion === selected.version) return;
  const current = selected ? selected.name + "@" + selected.version + " (" + selected.file + ")" : "清单缺失";
  throw new Error("项目或版本已变化：搜索时为 " + expected.provider + "@" + expected.projectVersion
    + " (" + expected.file + ")，当前为 " + current + "，请重新搜索");
}

function checkVersion(name: string, expected: string, current: string) {
  if (current !== expected) {
    throw new Error(name + "：入口版本已变化，搜索时为 " + expected + "，当前为 " + current + "，请重新搜索");
  }
}

function sourceIdentity(file: string, { name, version }: Record<string, unknown>) {
  return {
    name: name === undefined ? basename(dirname(file)) : text(name, file + " name"),
    version: version === undefined ? "local" : text(version, file + " version"),
  };
}

// 按调用时的绑定查安装位置。包版本与项目声明的 version 含义不同，不能相互覆盖。
async function installedDependencies(file?: string, name?: string) {
  const owner = file ? await readDependencies(file) : await readGlobal(readDependencies);
  const rows = [];
  const matches = [];
  if (owner) {
    const aliases = name !== undefined && Object.hasOwn(owner.refs, name) ? [name] : Object.keys(owner.refs);
    const find = browseSource(owner.file);
    for (const alias of aliases) {
      const ref = owner.refs[alias];
      const selected = name === alias
        ? await selectDependency(owner.file, alias, ref, undefined, "browse")
        : await find(alias, ref);
      if (!selected) continue;
      const directory = dirname(selected.file);
      if (selected.pin) {
        const pin = selected.pin;
        if (name === undefined) rows.push({ alias, ...releaseSummary(pin) });
        else if (name === alias || name === pin.name) {
          matches.push({ alias, detail: async () =>
            ({ alias, ...releaseSummary(pin), ...manifestDetails(pin), directory,
              documentation: await installedDocumentation(directory, pin),
              entries: publishedEntries(pin).map(summary) }) });
        }
        continue;
      }
      // 列表与按名匹配只读身份信息。选中详情时才需要提供方的全部公开入口。
      const identity = pluginSummary(selected.file, selected.doc);
      const pkg = isPackageRef(ref) ? ref.package : undefined;
      if (name !== undefined && name !== alias && name !== identity.name && name !== pkg) continue;
      const row = {
        alias, ...identity,
        source: pkg ? "pnpm:" + pkg : selected.file,
        packageVersion: selected.packageVersion,
      };
      if (name !== undefined) {
        matches.push({ alias, detail: async () =>
          ({ ...row, directory, ...await describeManifest(await readOverview(selected.file, selected.doc)) }) });
      } else rows.push(row);
    }
  }
  if (name === undefined) return rows;
  if (matches.length > 1) throw new Error(name + "：匹配多个项目，请使用依赖别名：" + matches.map(match => match.alias).join("、"));
  if (!matches.length) throw new Error("找不到项目：" + name);
  return matches[0].detail();
}

type Cli = Extract<DiscoveredEntry, { kind: "cli" }>;
type Context = Parameters<typeof describe>[1];

// 定向查所选节点；只有本次直接调用的项目能把 --version 传给自己的动作依赖。
async function sourceDetails(item: Cli, context: Context, file?: string) {
  const key = item.tree && selectedTarget(item.tree, context.path ?? []);
  const target = key === undefined ? undefined : item.targets?.get(key);
  const environment = target?.manifest ?? item.manifest;
  const raw = context.manifest?.file === environment ? context.manifest.raw : undefined;
  const ref = target && commandTarget(target.target, environment);
  const location = (resources: unknown) => ({
    location: { entry: item.entry, environment, format: "declaration" },
    resourceRoot: dirname(environment), resources: isStringArray(resources) ? resources : undefined,
  });
  if (ref?.kind === "action") {
    const owner = await readActions(environment, raw, ["resources"], []);
    const version = file && sameLocation(environment, file) ? context.version : undefined;
    const selected = await locateAction(owner, ref.action, version);
    return { ...location(owner.doc.resources), binding: publicAction(selected.owner, selected.name) };
  }
  const metadata = expandFields(raw ?? await readDocument(environment), environment, ["name", "version", "resources"]);
  if (!ref) return location(metadata.resources);
  const { name, version } = sourceIdentity(environment, metadata);
  return { ...location(metadata.resources), binding: { kind: ref.kind, provider: name, version } };
}

export { commandDescription };

async function artifactDetails(file: string, name: string, path: string[], selected?: { item: Cli; context: Context; pin?: Pin }) {
  const data = await commandDescription(file, name, path, selected?.item);
  if (!data) {
    if (selected) return;
    throw new Error(file + "：" + name + " 未提供结构化命令树，版本未知；请用 node " + quoteArg(file) + " --help 或重新构建");
  }
  const { provider, version, tree, defaultAction, defaultCli, binding, resources, example, examples, documentation } = data;
  const item: Cli = selected?.item ?? {
    name, provider, version, kind: "cli", entry: file, manifest: file, description: "", defaultAction, defaultCli, example, examples,
  };
  const context = selected?.context ?? { root: "node " + quoteArg(file), defaultCli: name, path };
  const pin = selected?.pin;
  const detail = await describe(item, { ...context, artifact: { root: dirname(file), tree, resources, pin } });
  return { ...detail, defaultCli, binding, resources, resourceRoot: dirname(file),
    documentation: await artifactDocumentation(dirname(file), documentation, resources, pin),
    location: { entry: file, environment: "embedded", format: "artifact", invokedAs: data.invokedAs } };
}

async function details(item: Parameters<typeof describe>[0], context: Context, file?: string) {
  if (item.kind !== "cli" || !("entry" in item)) return describe(item, context);
  if (item.tree) return { ...await describe(item, context), ...await sourceDetails(item, context, file) };
  if (/\.mjs$/i.test(item.entry)) {
    const pin = file ? await verifyCachedCommand(item) : await cachedManifestPin(item.manifest);
    if (pin || await regularFile(item.entry)) {
      const result = await artifactDetails(item.entry, item.exportName ?? item.name, context.path ?? [], { item, context, pin });
      if (result) return result;
    }
  }
  return { ...await describe(item, context), location: { entry: item.entry, format: "unstructured" } };
}

export async function queryDependencies({ alias, source }: { alias?: string; source?: string }, file?: string) {
  if (source === undefined) return installedDependencies(file, alias);
  if (file !== undefined) throw new Error("--source 和 --in 互斥");
  registryName(source, "--source");
  const pins = await sourceReleases(source, alias);
  if (alias === undefined) return pins.map(releaseSummary);
  const pin = pins.find(item => item.name === alias);
  if (!pin) throw new Error("找不到项目：" + alias + "（源 " + source + "）");
  return {
    ...releaseSummary(pin), ...manifestDetails(pin), documentation: { status: "unknown" },
    entries: publishedEntries(pin).map(summary),
  };
}

async function selectedAlias(file: string | undefined, alias: string, version?: string) {
  checkAliasVersion(file, version);
  const owner = file ? await readDependencies(file) : await readGlobal(readDependencies);
  if (!owner || !Object.hasOwn(owner.refs, alias)) throw new Error("--from 找不到项目依赖：" + alias);
  const selected = await selectDependency(owner.file, alias, owner.refs[alias], version, "browse");
  return { owner, selected };
}

async function pluginDetails(query: Query, file?: string) {
  const { name, from: alias, version, expected } = query;
  if (!name) throw new Error("--kind plugin 需要指定插件名");
  if (query.source !== undefined || query.artifact !== undefined) throw new Error("--kind plugin 只适用于本地清单");
  if (version && !alias) throw new Error("插件临时选版需要 --in 和 --from");
  const selected = alias ? (await selectedAlias(file, alias, version)).selected : undefined;
  const manifest = selected?.file ?? file ?? await globalFile();
  if (!manifest) {
    if (expected) checkProject(expected);
    throw new Error("找不到插件：" + name);
  }
  const raw = selected?.doc ?? await readDocument(manifest);
  const identity = pluginSummary(manifest, raw);
  if (expected) {
    checkProject(expected, { file: manifest, ...identity });
    checkVersion(name, expected.version, identity.version);
  }
  if (identity.name !== name) throw new Error(manifest + "：插件名为 " + identity.name + "，不是 " + name);
  return {
    kind: "plugin", alias, provider: name, file: manifest, directory: dirname(manifest),
    ...await describeManifest(await readOverview(manifest, raw)),
  };
}

export async function queryEntries(query: Query, file?: string) {
  const { name, source, version, launcher: entry, from: alias, expected } = query;
  if (source !== undefined) registryName(source, "--source");
  if (source !== undefined && file !== undefined) throw new Error("--source 和 --in 互斥");
  if (source !== undefined && version !== undefined) throw new Error("--source 和 --version 互斥");
  const path = query.path?.trim().split(/\s+/);
  const kindFilter = query.kind ?? (path ? "cli" : undefined);
  if (path && kindFilter !== "cli") throw new Error("--path 只适用于 cli 命令");
  if (path && !name) throw new Error("--path 需要指定命令名");
  if (kindFilter === "plugin") return pluginDetails(query, file);
  if (kindFilter !== undefined && kindFilter !== "cli" && kindFilter !== "action") throw new Error("--kind 需要 plugin、cli 或 action");
  if (expected && (!name || !kindFilter || source !== undefined || query.artifact !== undefined || version && !alias)) {
    throw new Error("show.expected 只用于按名称和种类点查搜索结果");
  }
  if (query.artifact !== undefined) {
    if (!name) throw new Error("--artifact 需要指定原导出命令名");
    if (file || alias !== undefined || version !== undefined || source !== undefined || kindFilter === "action") {
      throw new Error("--artifact 只适用于独立命令，不能和 --in、--from、--version、--source 并用");
    }
    const artifact = resolve(query.artifact);
    if (!/\.mjs$/i.test(artifact)) throw new Error("--artifact 需要 .mjs 文件");
    const target = await realpath(artifact);
    if (!await regularFile(target)) throw new Error(artifact + "：找不到制品");
    return artifactDetails(target, name, path ?? []);
  }
  const readDetail = async (file: string, raw?: Json) => {
    const read = entryReader(kindFilter, name, "browse");
    const doc = raw ?? await readDocument(file);
    const selected = await read(file, doc);
    const detail = { definition: selected, manifest: { file: selected.file, raw: doc } };
    if (!expected || !name) return detail;
    checkProject(expected, selected);
    // 直接取完整动作会展开契约片段。先从同一份原文只取目标的版本，再校验制品、读取契约。
    if (kindFilter === "action") {
      const { exports } = entryFields(doc, file, [], ["actions"], { actions: ["version"] });
      if (object(exports) && object(exports.actions) && Object.hasOwn(exports.actions, name)) {
        const action = exports.actions[name];
        const current = object(action) && action.version !== undefined
          ? text(action.version, file + " exports.actions." + name + ".version") : selected.version;
        checkVersion(name, expected.version, current);
      }
    }
    return detail;
  };

  let detail: Awaited<ReturnType<typeof readDetail>> | undefined;
  let inConsumerDirectory = file !== undefined;
  if (alias !== undefined) {
    if (source) throw new Error("--from 不能和 --source 并用");
    const { owner, selected } = await selectedAlias(file, alias, version);
    if (name === undefined) return (await entrySummaries(selected.file, selected.doc, kindFilter)).entries;
    detail = await readDetail(selected.file, selected.doc);
    if (kindFilter !== "cli") await verifyDependencyEntry(selected, "action", name);
    if (kindFilter !== "action") await verifyDependencyEntry(selected, "cli", name);
    // 只有默认全局环境按原名分派工具。其他环境按提供方目录展示，不推断使用方的挂载名。
    if (kindFilter !== "action") inConsumerDirectory ||= hasOwnCommands(await readCommands(owner.file));
  } else if (file && name === undefined) {
    return (await entrySummaries(file, undefined, kindFilter, version)).entries;
  } else if (expected || file) {
    detail = file ? await readDetail(file) : await readGlobal(readDetail);
    if (!detail && expected) checkProject(expected);
  }
  const { definition, manifest } = detail ?? {};
  const { entries, defaultCli } = source
    ? { entries: (await sourceReleases(source)).flatMap(publishedEntries), defaultCli: undefined }
    : await discoverEntries(definition ?? file, alias !== undefined ? undefined : version, name, kindFilter, "browse");
  if (name === undefined) return entries.filter(item => !kindFilter || item.kind === kindFilter).map(summary);
  const root = entry ?? (inConsumerDirectory ? localLauncher() : launcher());
  const matches = await Promise.all(entries.filter(item => item.name === name && (!kindFilter || item.kind === kindFilter)).map(async item => {
    if (expected) checkVersion(name, expected.version, item.version);
    const prior = expected?.declaration;
    if (prior) {
      const current = item.kind === "cli" && "tree" in item && item.tree && commandDeclaration(item.tree);
      if (!current || !sameLocation(prior.file, current.file) || prior.provider !== current.provider
        || prior.name !== current.name || prior.version !== current.version) {
        throw new Error(name + "：命令声明已变化，搜索时为 " + prior.provider + "@" + prior.version + "/" + prior.name + "，请重新搜索");
      }
    }
    if (!alias || !definition) return details(item, { root, defaultCli, version, path, manifest }, file);
    if (item.kind === "cli" && inConsumerDirectory) {
      return { alias, directory: dirname(definition.file), ...await details(item, { root, path, defaultCli, manifest }) };
    }
    const qualified = item.kind === "cli" ? item : { ...item, name: alias + "." + name };
    return { alias, ...await details(qualified, { root, path, manifest }) };
  }));
  if (!matches.length && kindFilter === "action" && !source) {
    throw new Error("当前环境未安装或未公开动作：" + name + "；请检查 --in 或用 --from 指定提供方");
  }
  if (!matches.length) throw new Error("找不到公开入口：" + (alias ? alias + "." : "") + name + (source ? "（源 " + source + "）" : ""));
  return matches.length === 1 ? matches[0] : matches;
}
