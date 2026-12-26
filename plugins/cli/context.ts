import type { Input } from "./command.ts";
import type { CommandContext } from "./tree.ts";

// 构建器把这个自足函数写入单文件，定制的分派器仍只需传递 input 和 cli。
export async function callCommand(
  fn: unknown, action: string, input: Input, cli: CommandContext & { commandDir?: string }, target: string,
): Promise<unknown> {
  if (typeof fn !== "function") throw new Error(cli.command + "：" + target + " 未导出函数");
  const controller = new AbortController();
  try {
    return await fn(input, { action, input, cli, signal: controller.signal });
  } catch (error) {
    controller.abort();
    throw error;
  }
}
