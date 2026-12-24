import { dirname } from "node:path";
import { executeArtifact, parseArtifact, type ArtifactRequest } from "../plugins/build/artifact.ts";
import { publish } from "../plugins/build/index.ts";
import { readProjectDefinition } from "./manifest.ts";
import { runAuthorRequest } from "./project.ts";

export async function authorCommand(
  path: string, command: string, args: string[], bundle?: Extract<ArtifactRequest, { target: "bundle" }>,
): Promise<unknown> {
  const definition = await readProjectDefinition(path);
  const { file } = definition;
  if (Object.hasOwn(definition.commands, command)) {
    const request = definition.commands[command];
    if (typeof request !== "string" || !request.trim()) throw new Error(file + "：commands." + command + " 需要请求文件");
    return runAuthorRequest(definition, request, args);
  }

  if (command === "build" || command === "pack") {
    if (args.length > 1 || args[0]?.startsWith("-")) throw new Error("用法：" + command + " [输出目录]");
    return executeArtifact(parseArtifact({ target: command, project: dirname(file), out: args[0] }), definition);
  }
  if (command === "bundle" && bundle) return executeArtifact(bundle);
  if (command === "publish") return publish({ definition, args });
  throw new Error(file + "：未声明作者命令 " + command);
}
