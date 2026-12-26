import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { regularFile } from "@just-run/paths";
import { launcher, quoteArg } from "@just-run/cli/invocation";
import { describe, projectDetails, publishedEntries, summary } from "@just-run/declarations/describe";
import { artifactDocumentation, describeProject } from "@just-run/declarations";
import { globalDefinition, sourceProjects } from "@just-run/project/cache";
import { publicAction, readDescription, selectedTarget } from "@just-run/declarations/artifact";
import type { Pin } from "@just-run/project/release";
import { sameLocation } from "@just-run/paths/location";
import { isPackageRef, projectName } from "@just-run/project/references";
import { hasOwnCommands, readProjectDefinition, type ProjectDefinition } from "@just-run/project";
import { isStringArray } from "@just-run/contracts";
import { findProjectSource, selectProject, type ResolvedProject } from "@just-run/project/resolve";
import { listProject, selectAction, type Entry as ProjectEntry } from "@just-run/project/discovery";
import { commandTarget } from "@just-run/cli/mounts";
import { checkAliasVersion, projectLauncher } from "./target.ts";

export async function dependencyCommands(project: ProjectDefinition, alias: string, target?: string, version?: string) {
  if (!Object.hasOwn(project.refs, alias)) throw new Error(project.file + "：找不到项目依赖：" + alias);
  return sourceCommands(await selectProject(project.file, alias, project.refs[alias], version), target);
}

async function sourceCommands(source: ResolvedProject, target?: string) {
  const dependency = await readProjectDefinition(source.file, source.doc);
  return (await listProject(dependency, undefined, target, "cli")).filter(entry => entry.kind === "cli");
}

// 同一次发现同时决定可见入口和默认命令，避免详情与实际分派使用不同的根。
export async function discoverEntries(file?: ProjectDefinition | string, version?: string, target?: string, kind?: ProjectEntry["kind"]) {
  const project = typeof file === "string" ? await readProjectDefinition(file) : file ?? await globalDefinition();
  if (project && (file || hasOwnCommands(project))) {
    return { entries: await listProject(project, version, target, kind), defaultCli: project.defaultCli };
  }
  if (version !== undefined) throw new Error("--version 需要项目依赖，请在项目目录中调用 jr，查询入口可指定 --project <目录>");
  if (!project || kind === "action") return { entries: [] };
  // 全局工具使用公开命令名。按声明选取源码或锁定的制品，不能只枚举锁里的发行项。
  const commands = new Map<string, ProjectEntry>();
  for (const [alias, ref] of Object.entries(project.refs)) {
    const selected = await findProjectSource(project.file, alias, ref);
    if (!selected) continue;
    for (const entry of await sourceCommands(selected, target)) {
      if (commands.has(entry.name)) throw new Error(project.file + "：全局命令重名 " + entry.name);
      commands.set(entry.name, entry);
    }
  }
  return { entries: [...commands.values()] };
}

export async function discover(file?: ProjectDefinition | string, version?: string, command?: string) {
  return (await discoverEntries(file, version, command, command === undefined ? undefined : "cli")).entries;
}

function projectSummary({ name, version, description, source, sourceName }: Pin) {
  return { name, version, description: description ?? "", source: sourceName ?? source };
}

type Query = {
  name?: string; source?: string; version?: string; launcher?: string;
  alias?: string; kind?: string; path?: string; artifact?: string;
};

// 按调用时的绑定查安装位置。包版本与项目声明的 version 含义不同，不能相互覆盖。
async function installedProjects(file?: string, name?: string) {
  const owner = file ? await readProjectDefinition(file) : await globalDefinition();
  const rows = [];
  const matches = [];
  if (owner) {
    const byAlias = name !== undefined && Object.hasOwn(owner.refs, name);
    for (const [alias, ref] of Object.entries(owner.refs)) {
      if (byAlias && name !== alias) continue;
      const selected = name === alias ? await selectProject(owner.file, alias, ref) : await findProjectSource(owner.file, alias, ref);
      if (!selected) continue;
      const directory = dirname(selected.file);
      if (selected.pin) {
        const pin = selected.pin;
        if (name === undefined) rows.push({ alias, ...projectSummary(pin) });
        else if (name === alias || name === pin.name) {
          matches.push({ alias, detail: async () =>
            ({ alias, ...projectSummary(pin), ...projectDetails(pin), directory,
              documentation: await artifactDocumentation(directory, "documentation" in pin ? pin.documentation : undefined, Object.keys(pin.artifacts)),
              entries: publishedEntries(pin).map(summary) }) });
        }
        continue;
      }
      const project = await readProjectDefinition(selected.file, selected.doc);
      const pkg = isPackageRef(ref) ? ref.package : undefined;
      if (name !== undefined && name !== alias && name !== project.name && name !== pkg) continue;
      const row = {
        alias, name: project.name, version: project.version, description: project.description,
        source: pkg ? "pnpm:" + pkg : project.file,
        packageVersion: selected.packageVersion,
      };
      if (name !== undefined) {
        matches.push({ alias, detail: async () =>
          ({ ...row, directory, ...await describeProject(project) }) });
      } else rows.push(row);
    }
  }
  if (name === undefined) return rows;
  if (matches.length > 1) throw new Error(name + "：匹配多个项目，请使用依赖别名：" + matches.map(match => match.alias).join("、"));
  if (!matches.length) throw new Error("找不到项目：" + name);
  return matches[0].detail();
}

type Cli = Extract<ProjectEntry, { kind: "cli" }>;
type Context = Parameters<typeof describe>[1];

// 定向查所选节点；只有本次直接调用的项目能把 --version 传给自己的动作依赖。
async function sourceDetails(item: Cli, context: Context, file?: string) {
  const key = item.tree && selectedTarget(item.tree, context.path ?? []);
  const target = key === undefined ? undefined : item.targets?.get(key);
  const environment = target?.manifest ?? item.manifest;
  const owner = await readProjectDefinition(environment);
  const resources = owner.doc.resources;
  const details = {
    location: { entry: item.entry, environment, format: "declaration" },
    resourceRoot: dirname(environment), resources: isStringArray(resources) ? resources : undefined,
  };
  if (!target) return details;
  const ref = commandTarget(target.target, environment);
  if (ref.kind !== "action") return { ...details, binding: { kind: ref.kind, project: owner.name, version: owner.version } };
  const selection = file && sameLocation(environment, file) ? context.version : undefined;
  const selected = await selectAction(owner, ref.action, { version: selection });
  return { ...details, binding: publicAction(selected.owner, selected.name) };
}

export async function commandDescription(file: string, name: string, path: string[], item?: Cli) {
  const data = await readDescription(file, name, path);
  if (item && data && (item.project !== data.project || item.version !== data.version)) {
    throw new Error(file + "：制品 " + data.project + "@" + data.version + " 与所选 "
      + item.project + "@" + item.version + " 不一致，请重新安装");
  }
  return data;
}

async function artifactDetails(file: string, name: string, path: string[], selected?: { item: Cli; context: Context }) {
  const data = await commandDescription(file, name, path, selected?.item);
  if (!data) {
    if (selected) return;
    throw new Error(file + "：" + name + " 未提供结构化命令树，版本未知；请用 node " + quoteArg(file) + " --help 或重新构建");
  }
  const { project, version, tree, defaultAction, defaultCli, binding, resources, example, examples, documentation } = data;
  const item: Cli = selected?.item ?? {
    name, project, version, kind: "cli", entry: file, manifest: file, description: "", defaultAction, defaultCli, example, examples,
  };
  const context = selected?.context ?? { root: "node " + quoteArg(file), defaultCli: name, path };
  const detail = describe(item, { ...context, descriptionTree: tree });
  return { ...detail, defaultCli, binding, resources, documentation: await artifactDocumentation(dirname(file), documentation, resources), resourceRoot: dirname(file),
    location: { entry: file, environment: "embedded", format: "artifact", invokedAs: data.invokedAs } };
}

async function details(item: Parameters<typeof describe>[0], context: Context, file?: string) {
  if (item.kind !== "cli" || !("entry" in item)) return describe(item, context);
  if (item.tree) return { ...describe(item, context), ...await sourceDetails(item, context, file) };
  if (/\.mjs$/i.test(item.entry) && await regularFile(item.entry)) {
    const result = await artifactDetails(item.entry, item.exportName ?? item.name, context.path ?? [], { item, context });
    if (result) return result;
  }
  return { ...describe(item, context), location: { entry: item.entry, format: "unstructured" } };
}

export async function queryEntries(kind: "project" | "plugin", query: Query, file?: string) {
  const { name, source, version, launcher: entry, alias } = query;
  if (source !== undefined) projectName(source, "--source");
  if (source !== undefined && version !== undefined) throw new Error("--source 和 --version 互斥");
  if (kind === "project") {
    if (!source) return installedProjects(file, name);
    const pins = await sourceProjects(source, name);
    if (name === undefined) return pins.map(projectSummary);
    const pin = pins.find(item => item.name === name);
    if (!pin) throw new Error("找不到项目：" + name + (source ? "（源 " + source + "）" : ""));
    return {
      ...projectSummary(pin), ...projectDetails(pin), documentation: { status: "unknown" },
      entries: publishedEntries(pin).map(summary),
    };
  }
  const path = query.path?.trim().split(/\s+/);
  const kindFilter = query.kind ?? (path ? "cli" : undefined);
  if (kindFilter !== undefined && kindFilter !== "cli" && kindFilter !== "action") throw new Error("--kind 需要 cli 或 action");
  if (path && kindFilter !== "cli") throw new Error("--path 只适用于 cli 命令");
  if (query.artifact !== undefined) {
    if (!name || file || alias !== undefined || version !== undefined || source !== undefined || kindFilter === "action") {
      throw new Error("--artifact 只适用于独立命令，不能和 --project、--alias、--version、--source 并用");
    }
    const artifact = resolve(query.artifact);
    if (!/\.mjs$/i.test(artifact)) throw new Error("--artifact 需要 .mjs 文件");
    const target = await realpath(artifact);
    if (!await regularFile(target)) throw new Error(artifact + "：找不到制品");
    return artifactDetails(target, name, path ?? []);
  }
  let project: ProjectDefinition | undefined;
  let inProjectDirectory = file !== undefined;
  if (alias !== undefined) {
    if (source) throw new Error("--alias 不能和 --source 并用");
    checkAliasVersion(file, version);
    const owner = file ? await readProjectDefinition(file) : await globalDefinition();
    if (!owner || !Object.hasOwn(owner.refs, alias)) throw new Error("--alias 找不到项目依赖：" + alias);
    const selected = await selectProject(owner.file, alias, owner.refs[alias], version);
    project = await readProjectDefinition(selected.file, selected.doc);
    // 只有默认全局环境按原名分派工具。其他环境按提供方目录展示，不推断使用方的挂载名。
    inProjectDirectory ||= hasOwnCommands(owner);
  }
  const { entries, defaultCli } = source
    ? { entries: (await sourceProjects(source)).flatMap(publishedEntries), defaultCli: undefined }
    : await discoverEntries(project ?? file, project ? undefined : version, name, kindFilter);
  if (name === undefined) return entries.map(summary);
  const root = entry ?? (inProjectDirectory ? projectLauncher() : launcher());
  const matches = await Promise.all(entries.filter(item => item.name === name && (!kindFilter || item.kind === kindFilter)).map(async item => {
    if (!alias || !project) return details(item, { root, defaultCli, version, path }, file);
    if (item.kind === "cli" && inProjectDirectory) {
      return { alias, directory: dirname(project.file), ...await details(item, { root, path, defaultCli }) };
    }
    const qualified = item.kind === "cli" ? item : { ...item, name: alias + "." + name };
    return { alias, ...await details(qualified, { root, path }) };
  }));
  if (!matches.length && kindFilter === "action" && !source) {
    throw new Error("当前环境未安装或未公开动作：" + name + "；请检查 --project 或用 --alias 指定提供方");
  }
  if (!matches.length) throw new Error("找不到公开入口：" + (alias ? alias + "." : "") + name + (source ? "（源 " + source + "）" : ""));
  return matches.length === 1 ? matches[0] : matches;
}
