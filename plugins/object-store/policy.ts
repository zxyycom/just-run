import options from "./options.json" with { type: "json" };

const fields = options.settings.schema.properties;
export const defaultLimits = {
  maxBytes: fields.maxBytes.default,
  maxFiles: fields.maxFiles.default,
  maxBatchBytes: fields.maxBatchBytes.default,
};
export type Limits = typeof defaultLimits;
export type PolicyOptions = Partial<Limits> & { defaultTTL?: string; maxTTL?: string };
export class FileInputError extends Error {}

export function checkCount(count: number, { maxFiles }: Limits) {
  if (!count) throw new FileInputError("每批至少需要一个文件");
  if (count > maxFiles) throw new FileInputError(`本批有 ${count} 个位置（含重复项），超过 maxFiles=${maxFiles}，请分批`);
}

export function checkSize(size: number, { maxBytes }: Limits) {
  if (!Number.isSafeInteger(size) || size < 1) throw new FileInputError("单件 size 须为正安全整数字节数");
  if (size > maxBytes) throw new FileInputError(`单件 ${size} 字节，超过 maxBytes=${maxBytes}`);
}

export function checkTotal(bytes: number, { maxBatchBytes }: Limits) {
  if (bytes > maxBatchBytes) throw new FileInputError(`去重后累计 ${bytes} 字节，超过 maxBatchBytes=${maxBatchBytes}，请分批`);
}

const seconds = new Map([["s", 1], ["m", 60], ["h", 3600], ["d", 86400]]);
const duration = new RegExp(fields.defaultTTL.pattern);
function ttlSeconds(value: unknown, field: string) {
  const unit = typeof value === "string" ? seconds.get(value.slice(-1)) : undefined;
  if (typeof value !== "string" || !unit || !duration.test(value)) {
    throw Error(field + " 须为正整数加 s、m、h 或 d，如 15m");
  }
  const ttl = Number(value.slice(0, -1)) * unit;
  if (ttl > 604_800) throw Error(field + " 超过 R2 签名上限 7d");
  return ttl;
}

export const defaultTTLSeconds = ttlSeconds(fields.defaultTTL.default, "defaultTTL");

function limit(field: keyof Limits, value: unknown) {
  if (value === undefined) return defaultLimits[field];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw Error(field + " 须为正安全整数");
  return value;
}

export function storagePolicy(input: Record<string, unknown>) {
  const maxBytes = limit("maxBytes", input.maxBytes);
  const maxFiles = limit("maxFiles", input.maxFiles);
  const maxBatchBytes = limit("maxBatchBytes", input.maxBatchBytes);
  const { defaultTTL = fields.defaultTTL.default, maxTTL = fields.maxTTL.default } = input;
  const standard = ttlSeconds(defaultTTL, "defaultTTL");
  const maximum = ttlSeconds(maxTTL, "maxTTL");
  if (standard > maximum) throw Error("defaultTTL 不能超过 maxTTL");
  function linkSeconds(ttl?: string) {
    if (ttl === undefined) return standard;
    const requested = ttlSeconds(ttl, "ttl");
    if (requested > maximum) throw Error("ttl 超过 maxTTL=" + maxTTL);
    return requested;
  }
  return { maxBytes, maxFiles, maxBatchBytes, linkSeconds };
}

function integer(value: string | undefined) {
  if (value === undefined) return;
  return /^[0-9]+$/.test(value) ? Number(value) : NaN;
}

export function environmentPolicy(env: NodeJS.ProcessEnv) {
  return storagePolicy({
    maxBytes: integer(env.OBJECT_STORE_MAX_BYTES),
    maxFiles: integer(env.OBJECT_STORE_MAX_FILES),
    maxBatchBytes: integer(env.OBJECT_STORE_MAX_BATCH_BYTES),
    defaultTTL: env.OBJECT_STORE_DEFAULT_TTL,
    maxTTL: env.OBJECT_STORE_MAX_TTL,
  });
}
