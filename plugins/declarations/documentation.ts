import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { verifyArtifact } from "@just-run/sources/artifact-store";
import { cachedManifestPin } from "@just-run/sources/cache";
import { readDeliveryDocumentation, type Pin } from "@just-run/sources/release";
import { readDocument } from "@just-run/dsl/document";
import { expandFields } from "@just-run/dsl";
import { isStringArray, object } from "@just-run/contracts/values";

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

export async function installedDocumentation(root: string, pin: Pin): Promise<Documentation> {
  const description = pin.documentation;
  if (!description) return { status: "unknown" };
  if (description.status !== "mapped") return description;
  const entry = join(root, description.entry);
  await verifyArtifact(entry, pin.artifacts[description.entry].sha256, root);
  return { status: "available", entry };
}

export async function sourceDocumentation({ file, doc }: { file: string; doc: { documentation?: unknown; resources?: unknown } }): Promise<Documentation> {
  const root = dirname(file);
  const pin = await cachedManifestPin(file);
  if (pin) {
    const declared = doc.documentation === undefined ? undefined
      : readDeliveryDocumentation(doc.documentation, Object.keys(pin.artifacts), file + " documentation");
    if (JSON.stringify(pin.documentation) !== JSON.stringify(declared)) {
      throw new Error(file + "：文档描述与发行锁不一致");
    }
    return installedDocumentation(root, pin);
  }
  if (doc.documentation !== undefined) {
    if (!isStringArray(doc.resources)) throw new Error(file + "：文档描述与发行锁不一致");
    return artifactDocumentation(root, doc.documentation, doc.resources);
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
  async function lookup(file: string) {
    const doc = expandFields(await readDocument(file), file, ["documentation", "resources"]);
    return sourceDocumentation({ file, doc });
  }
  // 多个候选可以指向同一版清单。本次只核对一次，仍按输入顺序分别返回结果。
  const pending = new Map<string, Promise<Documentation>>();
  return Promise.all(input.files.map(async file => {
    const previous = pending.get(file);
    if (previous) return { ...await previous };
    const result = lookup(file);
    pending.set(file, result);
    return result;
  }));
}
