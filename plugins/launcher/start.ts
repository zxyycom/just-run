import { invocation as active, launcher, quoteArg, type LauncherInfo } from "@just-run/cli/invocation";
import { globalDefinition } from "@just-run/project/cache";
import { hasOwnCommands, readProjectDefinition } from "@just-run/project";
import { commandTree, runStructuredCommand } from "@just-run/project/load";
import { projectFile } from "@just-run/manager/target";
import { writeTerminal } from "@just-run/cli/output";
import type { Terminal } from "@just-run/cli";
import { failed } from "@just-run/cli/terminal";

// 由 buildRuntime.start 显式接入，源码和发行版共用同一套环境选择。
export async function start(
  defaultCommand: ((args: string[]) => Promise<Terminal>) & { defaultCli?: string; sourceManifest?: string },
  options: Record<string, unknown> = {},
) {
  try {
    const { environment } = options;
    if (environment !== "nearest" && environment !== "global") {
      throw new Error("启动参数 environment 需要 nearest 或 global");
    }
    const host = { sourceManifest: defaultCommand.sourceManifest, launcherOptions: options };
    writeTerminal(await runEnvironment(
      process.argv.slice(2), environment, defaultCommand, defaultCommand.defaultCli, process.argv[1], host,
    ));
  } catch (error) {
    writeTerminal(failed(error));
  }
}

// 仅缺省全局环境使用随发行版提供的命令。接入的依赖不取代管理器；
// 恢复前也不应该为分派 install 而先去加载尚未安装的依赖。
export async function runEnvironment(
  args: string[], environment: "nearest" | "global", defaultCommand: (args: string[]) => Promise<Terminal>,
  defaultCli?: string, launcherEntry?: string, host?: LauncherInfo,
): Promise<Terminal> {
  const file = environment === "global" ? undefined : await projectFile();
  const projectLauncher = environment === "global" && defaultCli ? quoteArg(defaultCli) : undefined;
  return active.run({ ...host, file, projectLauncher, launcherEntry }, async () => {
    const project = file ? await readProjectDefinition(file) : await globalDefinition();
    if (!project || (!file && !hasOwnCommands(project))) return defaultCommand(args);
    if (project.defaultCli) {
      const root = await commandTree(project, project.defaultCli);
      return runStructuredCommand(root, args, { invocation: launcher() });
    }
    const { invokeProject } = await import("@just-run/manager/dispatch");
    return invokeProject(args, project);
  });
}
