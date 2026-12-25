import { spawn } from "node:child_process";
import { execute, isHelp, success, type Terminal } from "@just-run/cli";
import { commandInvocation, invocation as active, launcher, quoteArg } from "@just-run/cli/invocation";
import { json } from "@just-run/cli/terminal";
import { dependencyCommands, discover } from "./discovery.ts";
import { globalDefinition } from "@just-run/install/cache";
import { sameLocation } from "@just-run/paths/location";
import { readProjectDefinition, type ProjectDefinition } from "@just-run/project";
import { runProjectRequest, runStructuredCommand, type Entry } from "@just-run/project/load";
import { projectFile } from "./target.ts";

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
    const { authorCommand } = await import("@just-run/build/author");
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
