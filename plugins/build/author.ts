import { dirname } from "node:path";
import { executeArtifact, parseArtifact } from "./artifact.ts";
import { build, publish } from "./index.ts";
import { readAll } from "@just-run/declarations/manifest";
import { runAuthorRequest } from "@just-run/local/requests";

// 安装作者目录只使用内置构建和本地发行；不分派项目的同名请求。
export async function buildAuthor(file: string, dist: string, feed: string) {
  const { directory } = await build({ file, args: [dist] });
  return publish({ file, args: [directory, feed] });
}

export function declaredRequest({ commands, file }: { commands: Record<string, unknown>; file: string }, command: string) {
  if (!Object.hasOwn(commands, command)) return;
  const request = commands[command];
  if (typeof request !== "string" || !request.trim()) throw new Error(file + "：commands." + command + " 需要请求文件");
  return request;
}

export async function authorCommand(path: string, command: string, args: string[]): Promise<unknown> {
  const definition = await readAll(path);
  const { file } = definition;
  const request = declaredRequest(definition, command);
  if (request) return runAuthorRequest(definition, request, args);

  if (command === "build" || command === "pack") {
    if (args.length > 1 || args[0]?.startsWith("-")) throw new Error("用法：" + command + " [输出目录]");
    return executeArtifact(parseArtifact({ target: command, project: dirname(file), out: args[0] }), definition);
  }
  if (command === "publish") return publish({ definition, args });
  throw new Error(file + "：未声明作者命令 " + command);
}
