import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { text } from "../../../src/config.ts";
import { globalManifest, queryEntries } from "../../../src/discovery.ts";
import { invokeDependency, invokeProject, projectFile, projectLauncher } from "../../../src/environment.ts";
import { manageProject } from "../../../src/install.ts";
import { inspectProject } from "../../../src/manifest.ts";
import { isStringArray, plainObject } from "../../../src/model.ts";
import { setup as setupPath } from "../../../src/setup.ts";
import { command, terminal } from "../terminal.ts";

function fields(input: unknown, operation: string, allowed: readonly string[]) {
  if (!plainObject(input)) throw new Error(operation + "：需要参数对象");
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new Error(operation + "：不支持字段 " + key);
  }
  return input;
}

function targetFile({ project, global }: { project?: unknown; global?: unknown }, allowNode = false) {
  if (project !== undefined && global !== undefined) throw new Error("project 和 global 互斥");
  if (global !== undefined && global !== true) throw new Error("global 必须为 true");
  return global === true ? undefined : projectFile(project, allowNode);
}

// 随版动作使用自己的入口和同版资源；普通 CLI 的资源仍由 pnpm 适配层从启动制品定位。
function managementHost() {
  const configured = (import.meta as ImportMeta & { jrLauncher?: unknown }).jrLauncher;
  if (typeof configured === "string") return { launcherEntry: configured, resources: dirname(configured) };
  return {
    launcherEntry: import.meta.url.endsWith(".ts")
      ? fileURLToPath(new URL("../../../src/cli.ts", import.meta.url)) : process.argv[1],
  };
}

// 省略内部对象未提供的可选字段；动作运行时负责 JSON 校验和快照，CLI 负责序列化。
function presentFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(presentFields);
  if (!plainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
    .map(([key, item]) => [key, presentFields(item)]));
}

const managementFields = {
  install: ["target", "source", "frozenLockfile"],
  add: ["target"],
  use: ["target", "source"],
  update: ["target", "latest"],
  remove: ["target"],
  link: ["target"],
  unlink: ["target"],
};
function management(operation: keyof typeof managementFields) {
  const linkOnly = operation === "link" || operation === "unlink";
  const allowed = [...(linkOnly ? ["global"] : ["project", "global"]), ...managementFields[operation]];
  return async (input: unknown) => {
    const { project, global, target, source, latest, frozenLockfile } = fields(input, operation, allowed);
    if (linkOnly) {
      if (global !== undefined && global !== true) throw new Error(operation + " 只作用于全局环境");
      return manageProject(operation, { target }, managementHost());
    }
    if (project === undefined && global === undefined) throw new Error("写入需要指定 project 或 global: true");
    const file = await targetFile({ project, global }, operation !== "use");
    return presentFields(await manageProject(operation, { target, source, latest, frozenLockfile }, {
      ...managementHost(), projectFile: file,
    }));
  };
}

export const install = management("install");
export const add = management("add");
export const use = management("use");
export const update = management("update");
export const remove = management("remove");
export const link = management("link");
export const unlink = management("unlink");
export const setup = (input: unknown) => {
  const { apply, remove, profile } = fields(input, "setup", ["apply", "remove", "profile"]);
  return setupPath({ apply, remove, profile });
};

function optionalText(value: unknown, name: string) {
  return value === undefined ? undefined : text(value, name);
}

function queryAction(kind: "project" | "plugin", mode: "List" | "Info") {
  const operation = kind + mode;
  const info = mode === "Info";
  const allowed = ["project", "global", "source", ...(info ? ["name"] : []),
    ...(kind === "plugin" ? ["version", ...(info ? ["kind", "path", "alias", "artifact"] : [])] : [])];
  return async (input: unknown) => {
    const { project, global, ...query } = fields(input, operation, allowed);
    const name = info ? text(query.name, operation + " name") : undefined;
    const source = optionalText(query.source, "source");
    const artifact = optionalText(query.artifact, "artifact");
    if ((source !== undefined || artifact !== undefined) && (project !== undefined || global !== undefined)) {
      throw new Error((source !== undefined ? "source" : "artifact") + " 不能和 project 或 global 并用");
    }
    const file = source === undefined && artifact === undefined ? await targetFile({ project, global }) : undefined;
    return presentFields(await queryEntries(kind, {
      name, source, artifact, version: optionalText(query.version, "version"),
      kind: optionalText(query.kind, "kind"), path: optionalText(query.path, "path"), alias: optionalText(query.alias, "alias"),
      launcher: kind === "plugin" && info && file ? projectLauncher() : undefined,
    }, file));
  };
}

export const projectList = queryAction("project", "List");
export const projectInfo = queryAction("project", "Info");
export const pluginList = queryAction("plugin", "List");
export const pluginInfo = queryAction("plugin", "Info");
export const projectRun = terminal<{ alias: string; command: string; args: string[] }>(async ({ alias, command, args }) => {
  if (typeof alias !== "string" || typeof command !== "string" || !isStringArray(args)) {
    throw new Error("需要项目别名、命令名和字符串参数数组 args");
  }
  return invokeDependency(alias, command, args);
});

export const inspect = async (input: unknown) => {
  const { file, project, global } = fields(input, "inspect", ["file", "project", "global"]);
  if (file !== undefined && (project !== undefined || global !== undefined)) throw new Error("清单文件与 project 或 global 不能同时指定");
  if (project === undefined && global === undefined) return inspectProject(optionalText(file, "file"));
  return inspectProject(await targetFile({ project, global }) ?? globalManifest());
};

// CLI 负责把当前命令环境转换为明确的写入目标，并将业务结果适配为终端协议。
function cliManagement(work: (input: unknown) => Promise<unknown>) {
  return command<Record<string, unknown>>(async input => {
    if (input.project !== undefined || input.global !== undefined) return work(input);
    const file = await projectFile();
    return work(file ? { ...input, project: dirname(file) } : { ...input, global: true });
  });
}
export const cliInstall = cliManagement(install);
export const cliAdd = cliManagement(add);
export const cliUse = cliManagement(use);
export const cliUpdate = cliManagement(update);
export const cliRemove = cliManagement(remove);
export const cliLink = command(link);
export const cliUnlink = command(unlink);
export const cliSetup = command(setup);
export const cliProjectList = command(projectList);
export const cliProjectInfo = command(projectInfo);
export const cliPluginList = command(pluginList);
export const cliPluginInfo = command(pluginInfo);
export const cliInspect = command(inspect);

export const invoke = terminal<{ args: string[] }>(async ({ args }) => {
  if (!isStringArray(args)) throw new Error("命令需要字符串参数数组 args");
  return invokeProject(args, await projectFile());
});
