import { join } from "node:path";
import { checkDirectory, regularFile } from "./artifact-store.ts";
import { entryInfo } from "./config.ts";
import { globalPins, selectProject } from "./install.ts";
import { projectName, type Pin } from "./install-release.ts";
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

// 一次发现只查询一个环境，项目中没有的命令不能由全局命令补齐。
export async function discover(file?: ProjectDefinition | string, version?: string) {
  if (file) return listProject(file, version);
  const project = await globalDefinition();
  if (project && hasOwnCommands(project)) return listProject(project, version);
  if (version !== undefined) throw new Error("--version 需要项目依赖，请在项目目录中调用 jr，查询入口可指定 --project <目录>");
  if (!project) return [];
  // 全局工具使用公开命令名。按声明选取源码或锁定的制品，不能只枚举锁里的发行项。
  const commands = new Map<string, ProjectEntry>();
  for (const [alias, ref] of Object.entries(project.refs)) {
    const source = await selectProject(project.file, alias, ref);
    const dependency = await readProjectDefinition(source.file, source.doc);
    for (const entry of await listProject(dependency)) {
      if (entry.kind !== "cli") continue;
      if (commands.has(entry.name)) throw new Error(project.file + "：全局命令重名 " + entry.name);
      commands.set(entry.name, entry);
    }
  }
  return [...commands.values()];
}

function projectSummary({ name, version, description, source, sourceName }: Pin) {
  return { name, version, description: description ?? "", source: sourceName ?? source };
}

// 发行清单的外置 Schema 保留声明的引用，不将它当作本地文件读取。
function publishedEntries(pin: Pin) {
  const { name: project, version, source } = projectSummary(pin);
  const entries = [];
  for (const group of ["actions", "cli"] as const) {
    const kind = group === "actions" ? "action" : "cli";
    for (const [name, value] of Object.entries(pin.exports[group] ?? {})) {
      const spec: Record<string, unknown> = typeof value === "string" ? {} : value;
      const info = entryInfo(spec, { description: pin.description, example: pin.example }, "exports." + group + "." + name);
      const example = info.example?.replaceAll("{name}", () => name);
      entries.push({ name, kind, project, version, source, ...info, example, spec } as const);
    }
  }
  return entries;
}

type Entry = Awaited<ReturnType<typeof listProject>>[number] | ReturnType<typeof publishedEntries>[number];

function summary(item: Entry) {
  const { kind, name, project, version, description } = item;
  return { kind, name, project, version, description, ...("source" in item ? { source: item.source } : {}) };
}

// 仅返回公开描述和动作契约；执行路径、命令树等留在调度侧。
function detail(item: Entry) {
  const help = item.kind === "cli" ? item.help?.replaceAll("{name}", () => item.name) : item.help;
  const info = { ...summary(item), help, example: item.example };
  if (item.kind === "cli") return info;
  const contract = "spec" in item ? item.spec : item;
  const { schema, resultSchema, callbacks, slots, readOnly, uses } = contract;
  return { ...info, schema, resultSchema, callbacks, slots, readOnly, uses };
}

type Query = { name?: string; source?: string; version?: string };

export async function queryEntries(kind: "project" | "plugin", { name, source, version }: Query, file?: string) {
  if (source !== undefined) projectName(source, "--source");
  if (kind === "project") {
    const pins = source ? await sourceProjects(source, name) : Object.values(await globalPins());
    if (name === undefined) return pins.map(projectSummary);
    const pin = pins.find(item => item.name === name);
    if (!pin) throw new Error("找不到项目：" + name + (source ? "（源 " + source + "）" : ""));
    return { ...projectSummary(pin), runtime: pin.runtime, entries: publishedEntries(pin).map(summary) };
  }
  const entries = source ? (await sourceProjects(source)).flatMap(publishedEntries) : await discover(file, version);
  if (name === undefined) return entries.map(summary);
  const matches = entries.filter(item => item.name === name).map(detail);
  if (!matches.length) throw new Error("找不到公开入口：" + name + (source ? "（源 " + source + "）" : ""));
  return matches.length === 1 ? matches[0] : matches;
}
