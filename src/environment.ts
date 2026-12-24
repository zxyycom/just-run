import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { execute, isHelp, success, type Terminal } from "../plugins/cli/command.ts";
import { commandInvocation, invocation as active, launcher, quoteArg } from "../plugins/cli/invocation.ts";
import { json } from "../plugins/just-run/terminal.ts";
import { authorCommand } from "./build.ts";
import { dependencyCommands, discover, globalDefinition, globalManifest } from "./discovery.ts";
import { sameLocation } from "./install-release.ts";
import { absent, home } from "./install-sources.ts";
import { findProject, hasOwnCommands, readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { commandTree, runProjectRequest, runStructuredCommand, type Entry } from "./project.ts";

// 从全局入口查看本地项目时，示例使用管理器声明的默认入口。
export function projectLauncher() {
  return active.getStore()?.projectLauncher ?? launcher();
}

// 管理器的 undefined 表示全局。显式目录只找该目录，不沿父目录误改其他项目。
export async function projectFile(directory?: unknown, allowNodeProject = false): Promise<string | undefined> {
  let file: string | undefined;
  if (directory === undefined) {
    const selected = active.getStore();
    if (selected && "file" in selected) return selected.file;
    file = await findProject();
    if (!file) return;
  } else {
    if (typeof directory !== "string" || !directory.trim()) throw new Error("--project 需要项目目录");
    file = resolve(directory, "jr.yaml");
    const manifest = await stat(file).catch(absent);
    const target = !manifest && allowNodeProject
      ? await stat(resolve(directory, "package.json")).catch(absent)
      : manifest;
    if (!target?.isFile()) throw new Error("--project 找不到清单：" + file);
  }
  // 锁和启动器属于真实目录；显式项目目标即使通过目录别名也不能落到全局。
  if (sameLocation(file, globalManifest())) {
    if (directory !== undefined) throw new Error("--project 不能指向全局环境");
    return;
  }
  const root = await realpath(dirname(file));
  const globalRoot = await realpath(home()).catch(absent);
  if (globalRoot && sameLocation(root, globalRoot)) {
    if (directory !== undefined) throw new Error("--project 不能指向全局环境");
    return;
  }
  // 目录联接可能跨越父目录；保存的 ../ 引用必须从真实项目位置起算。
  return relative(dirname(file), root) ? join(root, "jr.yaml") : file;
}

// 仅缺省全局环境使用随发行版提供的命令。接入的依赖不取代管理器；
// 恢复前也不应该为分派 install 而先去加载尚未安装的依赖。
export async function runEnvironment(
  args: string[], environment: "nearest" | "global", defaultCommand: (args: string[]) => Promise<Terminal>,
  defaultCli?: string,
): Promise<Terminal> {
  const file = environment === "global" ? undefined : await projectFile();
  const projectLauncher = environment === "global" && defaultCli ? quoteArg(defaultCli) : undefined;
  return active.run({ file, projectLauncher }, async () => {
    const project = file ? await readProjectDefinition(file) : await globalDefinition();
    if (!project || (!file && !hasOwnCommands(project))) return defaultCommand(args);
    if (project.defaultCli) {
      const root = await commandTree(project, project.defaultCli);
      return runStructuredCommand(root, args, { invocation: launcher() });
    }
    return invokeProject(args, project);
  });
}

// 发行版根树的 argv 动作也走这里，不再进入根树本身。
export async function invokeProject(argv: string[], source?: ProjectDefinition | string): Promise<Terminal> {
  let [command, ...args] = argv;
  let selection: string | undefined;
  if (command === "--version") {
    [selection, command, ...args] = args;
    if (!selection || !command) throw new Error("--version 需要版本和项目命令");
  }
  const project = typeof source === "string" ? await readProjectDefinition(source) : source;
  const listing = project && !selection && (!command || isHelp(command));
  const entries = await discover(project, selection, listing ? undefined : command);
  const commands = entries.filter(entry => entry.kind === "cli");
  if (listing) {
    const names = [...commands.map(entry => entry.name), ...Object.keys(project.commands)];
    return success(project.name + "：" + (names.join("、") || "未声明命令") + "\n");
  }
  const cli = commands.find(entry => entry.name === command);
  if (cli) {
    const invocation = commandInvocation(active.getStore()?.command ?? launcher(), command, selection);
    return executeEntry(cli, args, invocation, project && sameLocation(cli.manifest, project.file) ? selection : undefined);
  }

  if (project && !selection && Object.hasOwn(project.commands, command)) {
    return json(await authorCommand(project.file, command, args));
  }
  throw new Error((project ? project.file + "：" : "") + "找不到公开命令：" + command);
}

// 指定依赖时只查该项目的公开命令，不走根命令树或作者命令。
export async function invokeDependency(alias: string, command: string, args: string[]): Promise<Terminal> {
  const file = await projectFile();
  const project = file ? await readProjectDefinition(file) : await globalDefinition();
  if (!project) throw new Error("找不到项目依赖：" + alias);
  const commands = await dependencyCommands(project, alias, command);
  const cli = commands.find(entry => entry.name === command);
  if (!cli) throw new Error(alias + "：找不到公开命令：" + command);
  const root = active.getStore()?.command ?? launcher();
  // 受管短命令借用 project run 分派，帮助和示例仍应使用用户输入的命令名。
  const invocation = process.env.JR_CLI === command ? quoteArg(command) : [root, quoteArg(alias), quoteArg(command)].join(" ");
  return executeEntry(cli, args, invocation);
}

async function executeEntry(
  cli: Extract<Entry, { kind: "cli" }>, args: string[], invocation: string, version?: string,
): Promise<Terminal> {
  if (cli.tree) return runStructuredCommand(cli, args, { invocation, version });
  if (/\.ya?ml$/i.test(cli.entry)) {
    const result = await runProjectRequest(cli.entry, cli.manifest, args, version);
    return cli.terminal ? execute("terminal", async () => result) : json(result);
  }
  const child = spawn(process.execPath, [cli.entry, ...args], {
    stdio: "inherit", windowsHide: true,
    // 共用制品的启动键、转导后的名称和可复制的调用方式互相独立。
    env: { ...process.env, JR_INVOKED_AS: cli.exportName ?? cli.name, JR_DISPLAY_NAME: cli.name, JR_CLI: invocation },
  });
  const exitCode = await new Promise<number>((accept, reject) => {
    child.once("error", reject);
    child.once("exit", code => accept(code ?? 1));
  });
  return { stdout: "", stderr: "", exitCode };
}
