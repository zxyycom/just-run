import { globalManifest, queryEntries } from "../../../src/discovery.ts";
import { invokeDependency, invokeProject, projectFile, projectLauncher } from "../../../src/environment.ts";
import { manageProject } from "../../../src/install.ts";
import { inspectProject } from "../../../src/manifest.ts";
import { isStringArray } from "../../../src/model.ts";
import { setup as setupPath } from "../../../src/setup.ts";
import { command, terminal } from "../terminal.ts";

type ProjectOption = { project?: string };
type ManagementInput = Parameters<typeof manageProject>[1] & ProjectOption;

function management(operation: Parameters<typeof manageProject>[0]) {
  const acceptsNode = operation === "add" || operation === "install" || operation === "remove" || operation === "update";
  return command<ManagementInput>(async ({ project, ...input }) =>
    manageProject(operation, input, await projectFile(project, acceptsNode)));
}

export const install = management("install");
export const add = management("add");
export const use = management("use");
export const update = management("update");
export const remove = management("remove");
export const link = management("link");
export const unlink = management("unlink");
export const setup = command(setupPath);

type ProjectQuery = ProjectOption & { source?: string };
export const projectList = command<ProjectQuery>(async ({ project, ...query }) =>
  queryEntries("project", query, await projectFile(project)));
export const projectInfo = command<ProjectQuery & { name: string }>(async ({ project, ...query }) =>
  queryEntries("project", query, await projectFile(project)));
export const projectRun = terminal<{ alias: string; command: string; args: string[] }>(async ({ alias, command, args }) => {
  if (typeof alias !== "string" || typeof command !== "string" || !isStringArray(args)) {
    throw new Error("需要项目别名、命令名和字符串参数数组 args");
  }
  return invokeDependency(alias, command, args);
});

type PluginQuery = ProjectOption & { source?: string; version?: string };
export const pluginList = command<PluginQuery>(async ({ project, ...query }) =>
  queryEntries("plugin", query, await projectFile(project)));
type PluginInfo = PluginQuery & { name: string; kind?: string; path?: string; alias?: string; artifact?: string };
export const pluginInfo = command<PluginInfo>(async ({ project, ...query }) => {
  if (query.artifact !== undefined) {
    if (project !== undefined) throw new Error("--artifact 不能和 --project 并用");
    return queryEntries("plugin", query);
  }
  const file = await projectFile(project);
  return queryEntries("plugin", { ...query, launcher: file ? projectLauncher() : undefined }, file);
});

export const inspect = command<ProjectOption & { file?: string }>(async ({ file, project }) => {
  if (file !== undefined && project !== undefined) throw new Error("清单文件与 --project 不能同时指定");
  if (project === undefined) return inspectProject(file);
  return inspectProject(await projectFile(project) ?? globalManifest());
});

export const invoke = terminal<{ args: string[] }>(async ({ args }) => {
  if (!isStringArray(args)) throw new Error("命令需要字符串参数数组 args");
  return invokeProject(args, await projectFile());
});
