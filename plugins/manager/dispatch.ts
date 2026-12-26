import { spawn } from "node:child_process";
import { dirname } from "node:path";
import { execute, isHelp, success, type Terminal } from "@just-run/cli";
import { commandInvocation, invocation as active, launcher, quoteArg } from "@just-run/cli/invocation";
import { json } from "@just-run/cli/terminal";
import { dependencyCommands, discover } from "./discovery.ts";
import { expandFields } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import { sameLocation } from "@just-run/paths/location";
import { readCommands, readGlobal, type CommandSource } from "@just-run/declarations/manifest";
import { runStructuredCommand } from "@just-run/local/command";
import { type Entry } from "@just-run/declarations/discovery";
import { checkRuntime } from "@just-run/sources/release";
import { dependencies } from "@just-run/sources/references";
import { checkAliasVersion, projectFile } from "./target.ts";

// 发行版根树的 argv 动作也走这里，不再进入根树本身。
export async function invokeProject(argv: string[], source?: CommandSource | string): Promise<Terminal> {
  let [command, ...args] = argv;
  let selection: string | undefined;
  if (command === "--version") {
    [selection, command, ...args] = args;
    if (!selection || !command) throw new Error("--version 需要版本和项目命令");
  }
  const project = typeof source === "string" ? await readCommands(source) : source;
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
    const version = project && sameLocation(cli.manifest, project.file) ? selection : undefined;
    return executeEntry(cli, args, invocation, { version });
  }

  if (project && !selection && Object.hasOwn(project.commands, command)) {
    const { authorCommand } = await import("@just-run/build/author");
    return json(await authorCommand(project.file, command, args));
  }
  throw new Error((project ? project.file + "：" : "") + "找不到公开命令：" + command);
}

async function commandOwner(file: string) {
  const doc = expandFields(await readDocument(file), file, ["runtime", "plugins", "devPlugins"]);
  checkRuntime(doc.runtime, file);
  return { file, refs: dependencies(doc, file, true) };
}

// 指定依赖时只查提供方的公开命令，不要求使用方挂载它或拥有有效命令树。
export async function invokeDependency(
  alias: string, command: string, args: string[], { in: directory, version }: { in?: string; version?: string } = {},
): Promise<Terminal> {
  checkAliasVersion(directory, version);
  const file = await projectFile(directory);
  const project = file ? await commandOwner(file) : await readGlobal(commandOwner);
  if (!project) throw new Error("找不到项目依赖：" + alias);
  const commands = await dependencyCommands(project, alias, command, version);
  const cli = commands.find(entry => entry.name === command);
  if (!cli) throw new Error(alias + "：找不到公开命令：" + command);
  let root = active.getStore()?.command ?? launcher();
  if (directory !== undefined) {
    root += (directory.startsWith("-") ? " --in=" : " --in ") + quoteArg(directory);
    if (version) root += " --version " + quoteArg(version);
  }
  root += (alias.startsWith("-") ? " --from=" : " --from ") + quoteArg(alias);
  // 受管短命令借用 exec 分派，帮助和示例仍应使用用户输入的命令名。
  const invocation = directory === undefined && process.env.JR_CLI === command
    ? quoteArg(command) : root + " -- " + quoteArg(command);
  // 选版只用于定位直接依赖。使用方目录是命令输入，不切换管理命令的选源。
  return executeEntry(cli, args, invocation, { consumerDir: file && dirname(file) });
}

async function executeEntry(
  cli: Extract<Entry, { kind: "cli" }>, args: string[], invocation: string,
  { version, consumerDir }: { version?: string; consumerDir?: string },
): Promise<Terminal> {
  if (cli.tree) {
    const run = () => runStructuredCommand(cli, args, { invocation, version });
    return consumerDir ? active.run({ ...active.getStore(), consumerDir }, run) : run();
  }
  if (/\.ya?ml$/i.test(cli.entry)) {
    const { runRequest } = await import("@just-run/local/requests");
    const result = await runRequest(cli.entry, cli.manifest, args, version);
    return cli.terminal ? execute("terminal", async () => result) : json(result);
  }
  const child = spawn(process.execPath, [cli.entry, ...args], {
    stdio: "inherit", windowsHide: true,
    // 共用制品的启动键、转导后的名称和可复制的调用方式互相独立。
    env: {
      ...process.env, JR_INVOKED_AS: cli.exportName ?? cli.name, JR_DISPLAY_NAME: cli.name, JR_CLI: invocation,
      // 普通脚本也走这条分支；不能让它另起的 JR 命令继承本次目录。
      JR_CLI_PROJECT: consumerDir && process.pid + ":" + consumerDir,
    },
  });
  const exitCode = await new Promise<number>((accept, reject) => {
    child.once("error", reject);
    child.once("exit", code => accept(code ?? 1));
  });
  return { stdout: "", stderr: "", exitCode };
}
