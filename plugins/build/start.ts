import { runEnvironment } from "../../src/environment.ts";
import { writeTerminal } from "../../src/terminal.ts";
import type { Terminal } from "../cli/command.ts";
import { failed } from "../just-run/terminal.ts";

// 源码和发行版 JR 共用环境选择；普通命令的运行时不导入项目管理器。
export async function start(defaultCommand: (args: string[]) => Promise<Terminal>) {
  try {
    const args = process.argv.slice(2);
    writeTerminal(await runEnvironment(args) ?? await defaultCommand(args));
  } catch (error) {
    writeTerminal(failed(error));
  }
}
