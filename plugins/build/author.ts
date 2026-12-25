import { dirname, join } from "node:path";
import { executeArtifact, parseArtifact } from "./artifact.ts";
import { build, publish } from "./index.ts";
import { readProjectDefinition, type ProjectDefinition } from "@just-run/project";
import { runAuthorRequest } from "@just-run/project/load";

// 安装作者目录只使用内置构建和本地发行；不分派项目的同名请求。
export async function buildAuthor(file: string, dist: string, feed: string) {
  const { directory } = await build({ file, args: [dist] });
  return publish({ file, args: [directory, feed] });
}

function declaredRequest({ commands, file }: ProjectDefinition, command: string) {
  if (!Object.hasOwn(commands, command)) return;
  const request = commands[command];
  if (typeof request !== "string" || !request.trim()) throw new Error(file + "：commands." + command + " 需要请求文件");
  return request;
}

// bundle 的作者由 --project 指定；纯 JR 包不分派当前目录的作者命令。
export async function authorBundle(input: { out: string; jr: string; project?: string; config?: string }) {
  const preset = parseArtifact({ ...input, target: "bundle" });
  if (preset.target === "bundle" && preset.project) {
    const { project, out, jr, config } = preset;
    const definition = await readProjectDefinition(join(project, "jr.yaml"));
    const request = declaredRequest(definition, "bundle");
    if (request) {
      const args = [out, "--jr", jr, "--project", project];
      if (config !== undefined) args.push("--config", config);
      return runAuthorRequest(definition, request, args);
    }
  }
  return executeArtifact(preset);
}

export async function authorCommand(path: string, command: string, args: string[]): Promise<unknown> {
  const definition = await readProjectDefinition(path);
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
