import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { execute, success, type Terminal } from "../plugins/cli/command.ts";
import { json } from "../plugins/just-run/terminal.ts";
import { authorCommand } from "./build.ts";
import { discover, globalDefinition, globalManifest, hasOwnCommands } from "./discovery.ts";
import { absent, home } from "./install-sources.ts";
import { findProject, readProjectDefinition, type ProjectDefinition } from "./manifest.ts";
import { commandTree, loadProject, runComposition, runStructuredCommand, type Entry } from "./project.ts";

// 独立制品可能挂载另一个源码项目的管理动作。模块有多份，当前调用的选址只保留一份。
const scope = Symbol.for("just-run.environment");
const shared: typeof globalThis & { [scope]?: AsyncLocalStorage<{ file?: string }> } = globalThis;
const active = shared[scope] ??= new AsyncLocalStorage<{ file?: string }>();

// 管理器的 undefined 表示全局。显式目录只找该目录，不沿父目录误改其他项目。
export async function projectFile(directory?: string): Promise<string | undefined> {
  let file: string | undefined;
  if (directory === undefined) {
    const selected = active.getStore();
    if (selected) return selected.file;
    file = await findProject();
    if (!file) return;
  } else {
    if (!directory.trim()) throw new Error("--project 需要项目目录");
    file = resolve(directory, "jr.yaml");
    if (!(await stat(file).catch(absent))?.isFile()) throw new Error("--project 找不到清单：" + file);
  }
  // 锁和启动器属于目录；从目录别名进入时也要同步全局链接。
  if (file === globalManifest() || await realpath(dirname(file)) === await realpath(home()).catch(absent)) return;
  return file;
}

// 仅缺省全局环境使用随发行版提供的命令。use 写入的依赖不取代管理器；
// 恢复前也不应该为分派 install 而先去加载尚未安装的依赖。
export async function runEnvironment(
  args: string[], environment: "nearest" | "global", defaultCommand: (args: string[]) => Promise<Terminal>,
): Promise<Terminal> {
  const file = environment === "global" ? undefined : await projectFile();
  return active.run({ file }, async () => {
    const project = file ? await readProjectDefinition(file) : await globalDefinition();
    if (!project || (!file && !hasOwnCommands(project))) return defaultCommand(args);
    if (project.defaultCli) {
      const root = await commandTree(project, project.defaultCli);
      return runStructuredCommand(root, args);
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
  const entries = await discover(project, selection);
  const commands = entries.filter(entry => entry.kind === "cli");
  const cli = commands.find(entry => entry.name === command);
  if (cli) return executeEntry(cli, args, cli.manifest === project?.file ? selection : undefined);

  if (project && !selection) {
    if (Object.hasOwn(project.commands, command)) return json(await authorCommand(project.file, command, args));
    if (!command || command === "-h" || command === "--help") {
      const names = [...commands.map(entry => entry.name), ...Object.keys(project.commands)];
      return success(project.name + "：" + (names.join("、") || "未声明命令") + "\n");
    }
  }
  throw new Error((project ? project.file + "：" : "") + "找不到公开命令：" + command);
}

async function executeEntry(cli: Extract<Entry, { kind: "cli" }>, args: string[], version?: string): Promise<Terminal> {
  if (cli.tree) return runStructuredCommand(cli, args, version);
  if (/\.ya?ml$/i.test(cli.entry)) {
    const { registry } = await loadProject(cli.manifest, { version });
    const result = await runComposition(cli.entry, args, registry);
    return cli.terminal ? execute("terminal", async () => result) : json(result);
  }
  const child = spawn(process.execPath, [cli.entry, ...args], {
    stdio: "inherit", windowsHide: true,
    // 转导后的全名用于帮助；共用制品按原项目的公开入口选择启动参数。
    env: { ...process.env, JR_INVOKED_AS: cli.exportName ?? cli.name, JR_DISPLAY_NAME: cli.name },
  });
  const exitCode = await new Promise<number>((accept, reject) => {
    child.once("error", reject);
    child.once("exit", code => accept(code ?? 1));
  });
  return { stdout: "", stderr: "", exitCode };
}
