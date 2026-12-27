import { dirname, resolve } from "node:path";
import { executeArtifact, parseArtifact } from "./artifact.ts";
import { build, publish } from "./index.ts";
import { object } from "@just-run/contracts/values";
import { readActions, readAll } from "@just-run/declarations/manifest";
import { readDocument } from "@just-run/dsl/document";

// 安装作者目录只使用内置构建和本地发行；不分派项目的同名请求。
export async function buildAuthor(file: string, dist: string, feed: string) {
  const { directory } = await build({ file, args: [dist] });
  return publish({ file, args: [directory, feed] });
}

export function declaredRequest({ commands, file }: { commands?: unknown; file: string }, command: string) {
  if (commands === undefined) return;
  if (!object(commands)) throw new Error(file + " commands：需要具名对象");
  if (!Object.hasOwn(commands, command)) return;
  const request = commands[command];
  if (typeof request !== "string" || !request.trim()) throw new Error(file + "：commands." + command + " 需要请求文件");
  return request;
}

export async function authorCommand(path: string, command: string, args: string[]): Promise<unknown> {
  const file = resolve(path);
  const raw = await readDocument(file);
  const actions = await readActions(file, raw, ["commands"]);
  const request = declaredRequest({ file, commands: actions.doc.commands }, command);
  if (request) {
    const { runAuthorRequest } = await import("@just-run/local/requests");
    return runAuthorRequest(actions, request, args);
  }

  // 作者请求不依赖公开命令树；内置构建与发布仍对同一份清单做完整检查。
  if (command === "build" || command === "pack") {
    if (args.length > 1 || args[0]?.startsWith("-")) throw new Error("用法：" + command + " [输出目录]");
    const input = parseArtifact({ target: command, directory: dirname(file), out: args[0] });
    return executeArtifact(input, await readAll(file, raw));
  }
  if (command === "publish") return publish({ definition: await readAll(file, raw), args });
  throw new Error(file + "：未声明作者命令 " + command);
}
