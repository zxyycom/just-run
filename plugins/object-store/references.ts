import { maxBatchBytes, maxBytes, type ObjectInfo } from "./originals.ts";
import { objectPath, type Target } from "./r2.ts";

export type ObjectRef = ObjectInfo & { key: string };

// 只提取回执字段，原件快照中的 bytes 留在准备阶段。
export function reference(target: Target, { sha256, size, mediaType }: ObjectInfo): ObjectRef {
  return { key: objectPath(target, sha256), sha256, size, mediaType };
}

function fields(item: unknown) {
  if (!item || typeof item !== "object" || Object.keys(item).length !== 4 || !("key" in item) || !("sha256" in item)
    || !("size" in item) || !("mediaType" in item)) throw Error("对象引用缺少字段");
  return item;
}

function parseReference(item: unknown, target: Target): ObjectRef {
  const { key, sha256, size, mediaType } = fields(item);
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256) || key !== objectPath(target, sha256)
    || typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > maxBytes
    || typeof mediaType !== "string" || !/^[a-z0-9.+-]{1,32}\/[a-z0-9.+-]{1,64}$/.test(mediaType)) {
    throw Error("对象引用与当前授权域或文件元数据不符");
  }
  return { key, sha256, size, mediaType };
}

// 返回元数据快照。一个摘要只对应一个签名结果，冲突时不能按任一版本交付。
export function uniqueMetadata(items: ObjectInfo[]) {
  const seen = new Map<string, ObjectInfo>();
  for (const { sha256, size, mediaType } of items) {
    const prior = seen.get(sha256);
    if (prior && (prior.size !== size || prior.mediaType !== mediaType)) throw Error("同一对象的元数据冲突");
    if (!prior) seen.set(sha256, { sha256, size, mediaType });
  }
  return [...seen.values()];
}

// 只接受当前授权域能推导出的对象键，不把调用方给的路径交给签名器。
export function references(input: unknown, target: Target) {
  if (!input || typeof input !== "object" || !("objects" in input) || !Array.isArray(input.objects)
    || !input.objects.length || input.objects.length > 32
    || ("files" in input && input.files !== input.objects.length)) throw Error("无效的对象清单");
  const objects = input.objects.map((item: unknown) => parseReference(item, target));
  const unique = uniqueMetadata(objects);
  const bytes = unique.reduce((sum, item) => sum + item.size, 0);
  if (bytes > maxBatchBytes) throw Error("对象总量超过 64 MiB");
  return { objects, unique, summary: { files: objects.length, distinct: unique.length, bytes } };
}
