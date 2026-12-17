import { dirname, resolve } from "node:path";
import { build, publish } from "../plugins/build/index.ts";
import { readProjectDefinition } from "./manifest.ts";
import { loadProject, runComposition } from "./project.ts";

export async function authorCommand(file: string, command: string, args: string[]): Promise<unknown> {
  file = resolve(file);
  const definition = await readProjectDefinition(file);
  const project = { file, args };
  if (Object.hasOwn(definition.commands, command)) {
    const request = definition.commands[command];
    if (typeof request !== "string" || !request.trim()) throw new Error(file + "：commands." + command + " 需要请求文件");
    const { registry } = await loadProject(definition, { dev: true });
    return runComposition(resolve(dirname(file), request), project, registry);
  }

  // 只有公开模块的项目无需另写请求，也无需在构建、发布时执行目标模块。
  if (command === "build") return build(project);
  if (command === "publish") return publish(project);
  throw new Error(file + "：未声明作者命令 " + command);
}
