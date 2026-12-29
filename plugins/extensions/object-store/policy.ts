import options from "./options.json" with { type: "json" };
import { environmentLimits, fileLimits, type Limits } from "./limits.ts";

const fields = options.settings.schema.properties;
export type PolicyOptions = Partial<Limits> & { defaultTTL?: string; maxTTL?: string };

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

function linkPolicy(defaultTTL: unknown = fields.defaultTTL.default, maxTTL: unknown = fields.maxTTL.default) {
  const standard = ttlSeconds(defaultTTL, "defaultTTL");
  const maximum = ttlSeconds(maxTTL, "maxTTL");
  if (standard > maximum) throw Error("defaultTTL 不能超过 maxTTL");
  return (ttl?: string) => {
    if (ttl === undefined) return standard;
    const requested = ttlSeconds(ttl, "ttl");
    if (requested > maximum) throw Error("ttl 超过 maxTTL=" + maxTTL);
    return requested;
  };
}

export function storagePolicy(input: Record<string, unknown>) {
  return { ...fileLimits(input), linkSeconds: linkPolicy(input.defaultTTL, input.maxTTL) };
}

export function environmentPolicy(env: NodeJS.ProcessEnv) {
  return { ...environmentLimits(env), linkSeconds: linkPolicy(env.OBJECT_STORE_DEFAULT_TTL, env.OBJECT_STORE_MAX_TTL) };
}
