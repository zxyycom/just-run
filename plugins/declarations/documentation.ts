import { constants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { locked, readDeliveryDocumentation } from "@just-run/sources/release";
import { readDocument } from "@just-run/dsl/document";
import { expandFields } from "@just-run/dsl";
import { isStringArray, object } from "@just-run/contracts";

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

export async function sourceDocumentation(manifest: { file: string; doc: { documentation?: unknown; resources?: unknown } }): Promise<Documentation> {
  const root = dirname(manifest.file);
  if (manifest.doc.documentation !== undefined) {
    if (isStringArray(manifest.doc.resources)) {
      return artifactDocumentation(root, manifest.doc.documentation, manifest.doc.resources);
    }
    // 发行安装目录的清单不带 resources；同目录锁保留已校验的制品清单。
    const lockFile = join(root, "jr.lock");
    const pin = locked(await readFile(lockFile, "utf8"), lockFile);
    if (!("artifacts" in pin)) throw new Error(manifest.file + "：文档描述与发行锁不一致");
    const resources = Object.keys(pin.artifacts);
    const declared = readDeliveryDocumentation(manifest.doc.documentation, resources, manifest.file + " documentation");
    if (JSON.stringify(pin.documentation) !== JSON.stringify(declared)) {
      throw new Error(manifest.file + "：文档描述与发行锁不一致");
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

// 审阅多个项目时只定位文档，不展开每份清单的公开命令树。
export async function documentation(input: unknown) {
  if (!object(input) || !isStringArray(input.files) || !input.files.every(isAbsolute)
    || Object.keys(input).some(key => key !== "files")) {
    throw new Error("documentation 需要 files（项目清单绝对路径数组）");
  }
  return Promise.all(input.files.map(async file => {
    const doc = expandFields(await readDocument(file), file, ["documentation", "resources"]);
    return sourceDocumentation({ file, doc });
  }));
}
