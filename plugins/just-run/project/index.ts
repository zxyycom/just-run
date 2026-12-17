import { globalManifest, queryEntries } from "../../../src/discovery.ts";
import { invokeProject, projectFile } from "../../../src/environment.ts";
import { manageProject } from "../../../src/install.ts";
import { inspectProject } from "../../../src/manifest.ts";
import { isStringArray } from "../../../src/model.ts";
import { setup as setupPath } from "../../../src/setup.ts";
import { command, terminal } from "../terminal.ts";

type ProjectOption = { project?: string };
type ManagementInput = Parameters<typeof manageProject>[1] & ProjectOption;

function management(operation: Parameters<typeof manageProject>[0]) {
  return command<ManagementInput>(async ({ project, ...input }) =>
    manageProject(operation, input, await projectFile(project)));
}

export const install = management("install");
export const use = management("use");
export const update = management("update");
export const remove = management("remove");
export const link = management("link");
export const unlink = management("unlink");
export const setup = command(setupPath);

export const projectList = command<{ source?: string }>(async input => queryEntries("project", input));
export const projectInfo = command<{ name: string; source?: string }>(async input => queryEntries("project", input));

type PluginQuery = ProjectOption & { source?: string; version?: string };
export const pluginList = command<PluginQuery>(async ({ project, ...query }) =>
  queryEntries("plugin", query, await projectFile(project)));
export const pluginInfo = command<PluginQuery & { name: string }>(async ({ project, ...query }) =>
  queryEntries("plugin", query, await projectFile(project)));

export const inspect = command<ProjectOption & { file?: string }>(async ({ file, project }) => {
  if (file !== undefined && project !== undefined) throw new Error("清单文件与 --project 不能同时指定");
  if (project === undefined) return inspectProject(file);
  return inspectProject(await projectFile(project) ?? globalManifest());
});

export const invoke = terminal<{ args: string[] }>(async ({ args }) => {
  if (!isStringArray(args)) throw new Error("命令需要字符串参数数组 args");
  return invokeProject(args, await projectFile());
});
