import { dirname, join } from "node:path";
import { launcher } from "../plugins/cli/invocation.ts";
import { describe, projectDetails, publishedEntries, summary } from "../plugins/declarations/describe.ts";
import { checkDirectory, regularFile } from "./artifact-store.ts";
import { text } from "./config.ts";
import { selectProject } from "./install.ts";
import { isPackageRef, projectName, type Pin } from "./install-release.ts";
import { home, sourceProjects } from "./install-sources.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { listProject, type Entry as ProjectEntry } from "./project.ts";

export function globalManifest() {
  return join(home(), "jr.yaml");
}

export async function globalDefinition() {
  const file = globalManifest();
  await checkDirectory(home());
  if (await regularFile(file)) return readProjectDefinition(file);
}

// 只有依赖的全局清单沿用发行版管理器；自定义清单的执行和查询都由其公开声明决定。
export function hasOwnCommands(project: ProjectDefinition) {
  return Object.keys(project.cli).length > 0 || Object.keys(project.commands).length > 0;
}

export async function dependencyCommands(project: ProjectDefinition, alias: string, target?: string) {
  if (!Object.hasOwn(project.refs, alias)) throw new Error(project.file + "：找不到项目依赖：" + alias);
  const source = await selectProject(project.file, alias, project.refs[alias]);
  const dependency = await readProjectDefinition(source.file, source.doc);
  return (await listProject(dependency, undefined, target, "cli")).filter(entry => entry.kind === "cli");
}

// 同一次发现同时决定可见入口和默认命令，避免详情与实际分派使用不同的根。
async function discoverEntries(file?: ProjectDefinition | string, version?: string, target?: string, kind?: ProjectEntry["kind"]) {
  const project = typeof file === "string" ? await readProjectDefinition(file) : file ?? await globalDefinition();
  if (project && (file || hasOwnCommands(project))) {
    return { entries: await listProject(project, version, target, kind), defaultCli: project.defaultCli };
  }
  if (version !== undefined) throw new Error("--version 需要项目依赖，请在项目目录中调用 jr，查询入口可指定 --project <目录>");
  if (!project || kind === "action") return { entries: [] };
  // 全局工具使用公开命令名。按声明选取源码或锁定的制品，不能只枚举锁里的发行项。
  const commands = new Map<string, ProjectEntry>();
  for (const alias of Object.keys(project.refs)) {
    for (const entry of await dependencyCommands(project, alias, target)) {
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
  alias?: string; kind?: string; path?: string;
};

// 按调用时的绑定查安装位置。包版本与项目声明的 version 含义不同，不能相互覆盖。
async function installedProjects(file?: string, name?: string) {
  const owner = file ? await readProjectDefinition(file) : await globalDefinition();
  const rows = [];
  if (owner) {
    const byAlias = name !== undefined && Object.hasOwn(owner.refs, name);
    for (const [alias, ref] of Object.entries(owner.refs)) {
      if (byAlias && name !== alias) continue;
      const selected = await selectProject(owner.file, alias, ref);
      const directory = dirname(selected.file);
      if (selected.pin) {
        const pin = selected.pin;
        if (name === undefined) rows.push({ alias, ...projectSummary(pin) });
        else if (name === alias || name === pin.name) {
          return { alias, ...projectSummary(pin), ...projectDetails(pin), directory, entries: publishedEntries(pin).map(summary) };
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
        return { ...row, directory, ...projectDetails(project), entries: (await listProject(project)).map(summary) };
      }
      rows.push(row);
    }
  }
  if (name !== undefined) throw new Error("找不到项目：" + name);
  return rows;
}

export async function queryEntries(kind: "project" | "plugin", query: Query, file?: string) {
  const { name, source, version, launcher: entry, alias } = query;
  if (source !== undefined) projectName(source, "--source");
  if (kind === "project") {
    if (!source) return installedProjects(file, name);
    const pins = await sourceProjects(source, name);
    if (name === undefined) return pins.map(projectSummary);
    const pin = pins.find(item => item.name === name);
    if (!pin) throw new Error("找不到项目：" + name + (source ? "（源 " + source + "）" : ""));
    return {
      ...projectSummary(pin), ...projectDetails(pin),
      entries: publishedEntries(pin).map(summary),
    };
  }
  const path = query.path === undefined ? undefined : text(query.path, "--path").trim().split(/\s+/);
  const kindFilter = query.kind ?? (path ? "cli" : undefined);
  if (kindFilter !== undefined && kindFilter !== "cli" && kindFilter !== "action") throw new Error("--kind 需要 cli 或 action");
  if (path && kindFilter !== "cli") throw new Error("--path 只适用于 cli 命令");
  let project: ProjectDefinition | undefined;
  let providerOnly = false;
  if (alias !== undefined) {
    if (source || version) throw new Error("--alias 不能和 --source 或 --version 并用");
    const owner = file ? await readProjectDefinition(file) : await globalDefinition();
    if (!owner || !Object.hasOwn(owner.refs, alias)) throw new Error("--alias 找不到项目依赖：" + alias);
    const selected = await selectProject(owner.file, alias, owner.refs[alias]);
    project = await readProjectDefinition(selected.file, selected.doc);
    providerOnly = owner.doc.exports !== undefined;
  }
  const { entries, defaultCli } = source
    ? { entries: (await sourceProjects(source)).flatMap(publishedEntries), defaultCli: undefined }
    : await discoverEntries(project ?? file, version, name, kindFilter);
  if (name === undefined) return entries.map(summary);
  const root = entry ?? launcher();
  const matches = entries.filter(item => item.name === name && (!kindFilter || item.kind === kindFilter)).map(item => {
    if (!alias || !project) return describe(item, { root, defaultCli, version, path });
    // 显式 exports 下依赖的命令未必对外可见，按提供方目录展示，不臆造使用方的挂载名。
    if (item.kind === "cli" && providerOnly) {
      return { alias, directory: dirname(project.file), ...describe(item, { root, path, defaultCli }) };
    }
    const qualified = item.kind === "cli" && !file ? item : { ...item, name: alias + "." + name };
    return { alias, ...describe(qualified, { root, path }) };
  });
  if (!matches.length) throw new Error("找不到公开入口：" + (alias ? alias + "." : "") + name + (source ? "（源 " + source + "）" : ""));
  return matches.length === 1 ? matches[0] : matches;
}
