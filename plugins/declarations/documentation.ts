import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { locked, readDeliveryDocumentation } from "../install/release.ts";
import type { ProjectDefinition } from "../project/manifest.ts";
import { isStringArray, object } from "../../packages/runtime/core/model.ts";

export type Documentation = { status: "available"; entry: string } | { status: "unavailable" | "unknown" };

async function readable(file: string) {
  try {
    if (!(await stat(file)).isFile()) return false;
    await access(file, constants.R_OK);
    return true;
  } catch (error) {
    if (object(error) && (error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "EACCES")) return false;
    throw error;
  }
}

export async function sourceDocumentation(project: ProjectDefinition): Promise<Documentation> {
  const root = dirname(project.file);
  if (project.doc.documentation !== undefined) {
    if (isStringArray(project.doc.resources)) {
      return artifactDocumentation(root, project.doc.documentation, project.doc.resources);
    }
    // 发行安装目录的清单不带 resources；同目录锁保留已校验的制品清单。
    const lockFile = join(root, "jr.lock");
    const pin = locked(await readFile(lockFile, "utf8"), lockFile);
    if (!("artifacts" in pin)) throw new Error(project.file + "：文档描述与发行锁不一致");
    const resources = Object.keys(pin.artifacts);
    const declared = readDeliveryDocumentation(project.doc.documentation, resources, project.file + " documentation");
    if (JSON.stringify(pin.documentation) !== JSON.stringify(declared)) {
      throw new Error(project.file + "：文档描述与发行锁不一致");
    }
    return artifactDocumentation(root, declared, resources);
  }
  const entry = join(root, "README.md");
  return await readable(entry) ? { status: "available", entry } : { status: "unavailable" };
}

// 嵌入信息只提供相对位置；旧制品没有元数据时不能从资源列表猜测。
export async function artifactDocumentation(root: string, value: unknown, resources: string[]): Promise<Documentation> {
  if (value === undefined) return { status: "unknown" };
  const description = readDeliveryDocumentation(value, resources, "制品文档描述");
  if (description.status !== "mapped") return description;
  const entry = join(root, description.entry);
  return await readable(entry) ? { status: "available", entry } : { status: "unavailable" };
}
