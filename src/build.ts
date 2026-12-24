import { dirname } from "node:path";
import { build, publish } from "../plugins/build/index.ts";
import { packPlugin } from "../plugins/build/package.ts";
import { readProjectDefinition } from "./manifest.ts";
import { runAuthorRequest } from "./project.ts";

export async function authorCommand(path: string, command: string, args: string[]): Promise<unknown> {
  const definition = await readProjectDefinition(path);
  const { file } = definition;
  if (Object.hasOwn(definition.commands, command)) {
    const request = definition.commands[command];
    if (typeof request !== "string" || !request.trim()) throw new Error(file + "：commands." + command + " 需要请求文件");
    return runAuthorRequest(definition, request, args);
  }

  // 只有公开模块的项目无需另写请求，也无需在构建、发布时执行目标模块。
  if (command === "pack") return packPlugin(definition, args);
  if (command === "build") return build({ definition, args });
  if (command === "publish") return publish({ definition, args });
  throw new Error(file + "：未声明作者命令 " + command);
}
