import { runEnvironment } from "../../src/environment.ts";
import { writeTerminal } from "../../src/terminal.ts";
import type { Terminal } from "../cli/command.ts";
import { failed } from "../just-run/terminal.ts";

// 源码和发行版 JR 共用环境选择；普通命令的运行时不导入项目管理器。
export async function start(
  defaultCommand: ((args: string[]) => Promise<Terminal>) & { defaultCli?: string },
  options: Record<string, unknown> = {},
) {
  try {
    const { environment } = options;
    if (environment !== "nearest" && environment !== "global") {
      throw new Error("启动参数 environment 需要 nearest 或 global");
    }
    writeTerminal(await runEnvironment(process.argv.slice(2), environment, defaultCommand, defaultCommand.defaultCli));
  } catch (error) {
    writeTerminal(failed(error));
  }
}
