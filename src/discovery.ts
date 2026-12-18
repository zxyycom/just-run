import { dirname, join } from "node:path";
import { commandInvocation, launcher } from "../plugins/cli/invocation.ts";
import { commandText } from "../plugins/cli/tree.ts";
import { checkDirectory, regularFile } from "./artifact-store.ts";
import { entryInfo, readDocument } from "./config.ts";
import { selectProject } from "./install.ts";
import { isPackageRef, projectName, type Pin } from "./install-release.ts";
import { home, sourceProjects } from "./install-sources.ts";
import { readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { object } from "./model.ts";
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

export async function dependencyCommands(project: ProjectDefinition, alias: string) {
  if (!Object.hasOwn(project.refs, alias)) throw new Error(project.file + "：找不到项目依赖：" + alias);
  const source = await selectProject(project.file, alias, project.refs[alias]);
  const dependency = await readProjectDefinition(source.file, source.doc);
  return (await listProject(dependency)).filter(entry => entry.kind === "cli");
}

// 同一次发现同时决定可见入口和默认命令，避免详情与实际分派使用不同的根。
async function discoverEntries(file?: ProjectDefinition | string, version?: string) {
  const project = typeof file === "string" ? await readProjectDefinition(file) : file ?? await globalDefinition();
  if (project && (file || hasOwnCommands(project))) {
    return { entries: await listProject(project, version), defaultCli: project.defaultCli };
  }
  if (version !== undefined) throw new Error("--version 需要项目依赖，请在项目目录中调用 jr，查询入口可指定 --project <目录>");
  if (!project) return { entries: [] };
  // 全局工具使用公开命令名。按声明选取源码或锁定的制品，不能只枚举锁里的发行项。
  const commands = new Map<string, ProjectEntry>();
  for (const alias of Object.keys(project.refs)) {
    for (const entry of await dependencyCommands(project, alias)) {
      if (commands.has(entry.name)) throw new Error(project.file + "：全局命令重名 " + entry.name);
      commands.set(entry.name, entry);
    }
  }
  return { entries: [...commands.values()] };
}

export async function discover(file?: ProjectDefinition | string, version?: string) {
  return (await discoverEntries(file, version)).entries;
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
      entries.push({ name, kind, project, version, source, ...info, spec } as const);
    }
  }
  return entries;
}

type Entry = ProjectEntry | ReturnType<typeof publishedEntries>[number];

function summary(item: Entry) {
  const { kind, name, project, version, description } = item;
  return { kind, name, project, version, description, ...("source" in item ? { source: item.source } : {}) };
}

// 仅返回公开描述和动作契约；执行路径、命令树等留在调度侧。
function detail(item: Entry, root: string, defaultCli?: string, version?: string) {
  const { example } = item;
  if (item.kind === "cli") {
    const cli = item.name === defaultCli ? root : commandInvocation(root, item.name, version);
    const expand = (text?: string) => text === undefined ? undefined : commandText(text, item.name, cli);
    return { ...summary(item), help: expand(item.help), example: typeof example === "string" ? expand(example) : example };
  }
  const contract = "spec" in item ? item.spec : item;
  const { schema, resultSchema, callbacks, slots, readOnly, uses } = contract;
  return {
    ...summary(item), help: item.help, example: typeof example === "string" ? example.replaceAll("{name}", () => item.name) : example,
    schema, resultSchema, callbacks, slots, readOnly, uses,
  };
}

type Query = { name?: string; source?: string; version?: string; launcher?: string };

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
          return { alias, ...projectSummary(pin), runtime: pin.runtime, directory, entries: publishedEntries(pin).map(summary) };
        }
        continue;
      }
      const project = await readProjectDefinition(selected.file, selected.doc);
      const pkg = isPackageRef(ref) ? ref.package : undefined;
      if (name !== undefined && name !== alias && name !== project.name && name !== pkg) continue;
      const metadata = pkg ? await readDocument(join(directory, "package.json")) : undefined;
      const row = {
        alias, name: project.name, version: project.version, description: project.doc.description ?? "",
        source: pkg ? "pnpm:" + pkg : project.file,
        packageVersion: object(metadata) && typeof metadata.version === "string" ? metadata.version : undefined,
      };
      if (name !== undefined) {
        return { ...row, directory, runtime: project.doc.runtime, entries: (await listProject(project)).map(summary) };
      }
      rows.push(row);
    }
  }
  if (name !== undefined) throw new Error("找不到项目：" + name);
  return rows;
}

export async function queryEntries(kind: "project" | "plugin", { name, source, version, launcher: entry }: Query, file?: string) {
  if (source !== undefined) projectName(source, "--source");
  if (kind === "project") {
    if (!source) return installedProjects(file, name);
    const pins = await sourceProjects(source, name);
    if (name === undefined) return pins.map(projectSummary);
    const pin = pins.find(item => item.name === name);
    if (!pin) throw new Error("找不到项目：" + name + (source ? "（源 " + source + "）" : ""));
    return {
      ...projectSummary(pin), runtime: pin.runtime,
      entries: publishedEntries(pin).map(summary),
    };
  }
  const { entries, defaultCli } = source
    ? { entries: (await sourceProjects(source)).flatMap(publishedEntries), defaultCli: undefined }
    : await discoverEntries(file, version);
  if (name === undefined) return entries.map(summary);
  const root = entry ?? launcher();
  const matches = entries.filter(item => item.name === name).map(item => detail(item, root, defaultCli, version));
  if (!matches.length) throw new Error("找不到公开入口：" + name + (source ? "（源 " + source + "）" : ""));
  return matches.length === 1 ? matches[0] : matches;
}
