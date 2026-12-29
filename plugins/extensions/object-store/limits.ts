import options from "./options.json" with { type: "json" };

const fields = options.settings.schema.properties;
export const defaultLimits = {
  maxBytes: fields.maxBytes.default,
  maxFiles: fields.maxFiles.default,
  maxBatchBytes: fields.maxBatchBytes.default,
};
export type Limits = typeof defaultLimits;
export class FileInputError extends Error {}

export function checkCount(count: number, { maxFiles }: Limits) {
  if (!count) throw new FileInputError("每批至少需要一个文件");
  if (count > maxFiles) throw new FileInputError(`本批有 ${count} 个位置（含重复项），超过 maxFiles=${maxFiles}，请分批`);
}

export function checkSize(size: unknown, { maxBytes }: Limits, index?: number): asserts size is number {
  const item = index === undefined ? "单件" : `第 ${index + 1} 项`;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
    throw new FileInputError(item + " size 须为正安全整数字节数");
  }
  if (size > maxBytes) throw new FileInputError(`${item} ${size} 字节，超过 maxBytes=${maxBytes}`);
}

export function checkTotal(bytes: number, { maxBatchBytes }: Limits) {
  if (bytes > maxBatchBytes) throw new FileInputError(`去重后累计 ${bytes} 字节，超过 maxBatchBytes=${maxBatchBytes}，请分批`);
}

function limit(field: keyof Limits, value: unknown) {
  if (value === undefined) return defaultLimits[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw Error(field + " 须为正安全整数");
  return value;
}

export function fileLimits(input: Record<string, unknown>): Limits {
  return {
    maxBytes: limit("maxBytes", input.maxBytes),
    maxFiles: limit("maxFiles", input.maxFiles),
    maxBatchBytes: limit("maxBatchBytes", input.maxBatchBytes),
  };
}

function integer(value: string | undefined) {
  if (value === undefined) return;
  return /^[0-9]+$/.test(value) ? Number(value) : NaN;
}

export function environmentLimits(env: NodeJS.ProcessEnv) {
  return fileLimits({
    maxBytes: integer(env.OBJECT_STORE_MAX_BYTES),
    maxFiles: integer(env.OBJECT_STORE_MAX_FILES),
    maxBatchBytes: integer(env.OBJECT_STORE_MAX_BATCH_BYTES),
  });
}
