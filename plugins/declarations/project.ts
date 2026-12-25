import { isAbsolute } from "node:path";
import { readProjectDefinition, type ProjectDefinition } from "../project/manifest.ts";
import { isStringArray, object } from "../../packages/runtime/core/model.ts";
import { listProject } from "../project/loader.ts";
import { describe as describeEntry, projectDetails, summary } from "./describe.ts";
import { sourceDocumentation } from "./documentation.ts";
export { artifactDocumentation, sourceDocumentation } from "./documentation.ts";

export async function describeProject(project: ProjectDefinition) {
  return {
    name: project.name, version: project.version, description: project.description,
    ...projectDetails(project), documentation: await sourceDocumentation(project),
    entries: (await listProject(project)).map(summary),
  };
}

// 动作只接受绝对清单路径，避免依赖执行器工作目录。
export async function describe(input: unknown) {
  if (!object(input) || typeof input.file !== "string" || !isAbsolute(input.file) || Object.keys(input).some(key => key !== "file")) {
    throw new Error("describe 需要 file（项目清单绝对路径）");
  }
  return JSON.parse(JSON.stringify(await describeProject(await readProjectDefinition(input.file))));
}

// 审阅多个项目时只定位文档，不展开每份清单的公开命令树。
export async function documentation(input: unknown) {
  if (!object(input) || !isStringArray(input.files) || !input.files.every(isAbsolute)
    || Object.keys(input).some(key => key !== "files")) {
    throw new Error("documentation 需要 files（项目清单绝对路径数组）");
  }
  return Promise.all(input.files.map(async file => sourceDocumentation(await readProjectDefinition(file))));
}

// 指定公开名称时才展开其详情；不调用动作或加载业务模块。
export async function entry(input: unknown) {
  if (!object(input) || typeof input.file !== "string" || !isAbsolute(input.file)
    || typeof input.name !== "string" || !input.name.trim()
    || input.kind !== undefined && input.kind !== "action" && input.kind !== "cli"
    || input.path !== undefined && (!Array.isArray(input.path) || !input.path.every(word => typeof word === "string"))
    || Object.keys(input).some(key => !["file", "name", "kind", "path"].includes(key))) {
    throw new Error("entry 需要 file（清单绝对路径）、name 和可选 kind、path");
  }
  if (input.path !== undefined && input.kind === "action") throw new Error("path 只适用于命令");
  const project = await readProjectDefinition(input.file);
  const kind = input.path === undefined ? input.kind : "cli";
  const matches = (await listProject(project, undefined, input.name, kind)).filter(item => item.name === input.name && (!kind || item.kind === kind));
  if (!matches.length) throw new Error(input.name + "：找不到公开入口");
  const result = matches.map(item => describeEntry(item, { root: "jr", defaultCli: project.defaultCli, path: input.path as string[] | undefined }));
  return JSON.parse(JSON.stringify(result.length === 1 ? result[0] : result));
}
