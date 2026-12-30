import { invocation as active, launcher, quoteArg, type LauncherInfo } from "@just-run/cli/invocation";
import { hasOwnCommands, readCommands, readGlobal } from "@just-run/declarations/manifest";
import { commandTree } from "@just-run/declarations/discovery";
import { runStructuredCommand } from "@just-run/local/command";
import { consumerManifest } from "@just-run/manager/target";
import { withRuntime } from "@just-run/sources/release";
import { writeTerminal } from "@just-run/cli/output";
import type { Terminal } from "@just-run/cli";
import { failed } from "@just-run/cli/terminal";

type DefaultCommand = ((args: string[]) => Promise<Terminal>) & {
  defaultCli?: string;
  sourceManifest?: string;
  globalLauncherEntry?: string;
  standalone?: { file: string; options(name: string): Record<string, unknown> | undefined };
};

// 由 buildRuntime.start 显式接入，源码和发行版共用同一套环境选择。
export async function start(defaultCommand: DefaultCommand, options: Record<string, unknown> = {}) {
  try {
    const { environment } = options;
    if (environment !== "nearest" && environment !== "global") {
      throw new Error("启动参数 environment 需要 nearest 或 global");
    }
    const { sourceManifest, globalLauncherEntry, standalone } = defaultCommand;
    const run = (globalEntry?: string) => runEnvironment(process.argv.slice(2), environment, defaultCommand, {
      launcherEntry: process.argv[1], globalLauncherEntry: globalEntry, sourceManifest, launcherOptions: options,
    });
    // 源码和普通 Node 包已由 startSource 建立上下文。单文件只认自身的根描述。
    if (sourceManifest) return writeTerminal(await run(globalLauncherEntry));
    const { readArtifactRuntime } = await import("@just-run/declarations/artifact");
    const version = await readArtifactRuntime(import.meta.filename);
    const entry = version && standalone?.options("global-jr")?.environment === "global" ? standalone.file : undefined;
    writeTerminal(await withRuntime(version, () => run(globalLauncherEntry ?? entry)));
  } catch (error) {
    writeTerminal(failed(error));
  }
}

// 全局项目只挂载依赖时，仍由宿主分派 install，先恢复依赖再加载它们。
export async function runEnvironment(
  args: string[], environment: "nearest" | "global", defaultCommand: DefaultCommand, host?: LauncherInfo,
): Promise<Terminal> {
  const file = environment === "global" ? undefined : await consumerManifest();
  const { defaultCli } = defaultCommand;
  const localLauncher = environment === "global" && defaultCli ? quoteArg(defaultCli) : undefined;
  return active.run({ ...host, file, localLauncher }, async () => {
    const definition = file ? await readCommands(file) : await readGlobal(readCommands);
    if (!definition || (!file && !hasOwnCommands(definition))) return defaultCommand(args);
    if (definition.defaultCli) {
      const root = await commandTree(definition, definition.defaultCli);
      return runStructuredCommand(root, args, { invocation: launcher() });
    }
    const { invokeCommand } = await import("@just-run/manager/dispatch");
    return invokeCommand(args, definition);
  });
}
