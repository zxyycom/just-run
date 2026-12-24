import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ObjectInfo } from "./originals.ts";
import { defaultTTLSeconds } from "./policy.ts";

const freshnessMs = 60 * 60_000;
const linkMarginMs = 30_000;

function sql(name: string) {
  return readFileSync(new URL(`./index/${name}.sql`, import.meta.url), "utf8");
}

export function objectKey({ sha256, size, mediaType }: ObjectInfo) {
  return sha256 + ":" + size + ":" + mediaType;
}

function scopedId(scope: string, key: string) {
  return createHash("sha256").update(scope).update("\0").update(key).digest("hex");
}

// 各连接独立编译查询，只复用准备和签名前后反复读取的 SQL 文本。
let hitSql: string | undefined;
function lookup(db: DatabaseSync, scope: string) {
  const hit = db.prepare(hitSql ??= sql("hit"));
  return (key: string, atMs: number, ttlSeconds?: number) => {
    const row = hit.get(scopedId(scope, key), atMs, atMs);
    if (!row) return "miss";
    const expiry = row.expires_ms;
    if (expiry === null) return "ready";
    if (typeof expiry !== "number" || !Number.isSafeInteger(expiry) || expiry <= atMs) return "miss";
    const requiredUntil = ttlSeconds === undefined ? atMs : atMs + ttlSeconds * 1_000 + linkMarginMs;
    return expiry > requiredUntil ? "ready" : "shortfall";
  };
}

// 一批共用一个只读连接；同一行区分无确认、清理时间不足以及可用。
function checkLinks(file: string, scope: string, items: ObjectInfo[], ttlSeconds: number) {
  if (!scope || !items.length) return { hits: [], shortfall: false };
  try {
    using db = new DatabaseSync(file, { readOnly: true });
    const status = lookup(db, scope);
    const now = Date.now();
    const hits: ObjectInfo[] = [];
    let shortfall = false;
    for (const item of items) {
      const result = status(objectKey(item), now, ttlSeconds);
      if (result === "ready") hits.push(item);
      if (result === "shortfall") shortfall = true;
    }
    return { hits, shortfall };
  } catch {
    // 索引缺失、忙碌或不可读时按未命中处理。
    return { hits: [], shortfall: false };
  }
}

export function confirmed(file: string, scope: string, items: ObjectInfo[], ttlSeconds = defaultTTLSeconds) {
  return checkLinks(file, scope, items, ttlSeconds).hits;
}

// 区分缺少确认与已知清理余量不足，避免建议不能延长寿命的 resolve。
export function requireConfirmed(file: string, scope: string, items: ObjectInfo[], ttlSeconds = defaultTTLSeconds) {
  const { hits, shortfall } = checkLinks(file, scope, items, ttlSeconds);
  if (hits.length === items.length) return;
  if (shortfall) throw Error("对象清理时间不足以覆盖链接期限和安全余量，请缩短 ttl");
  throw Error("对象确认已失效，请先 resolve");
}

// 执行端绑定索引和授权域，索引只保存对象标识和确认区间。
export function openIndex(file: string, scope: string, now = Date.now) {
  if (!scope) throw Error("missing scope");
  const db = new DatabaseSync(file);
  try {
    db.exec(sql("schema"));
    const status = lookup(db, scope);
    const has = (key: string, atMs: number, ttlSeconds?: number) => status(key, atMs, ttlSeconds) === "ready";
    const remember = db.prepare(sql("remember"));
    const prune = db.prepare(sql("prune"));
    let pruned = false;
    return {
      has,
      async ensure(key: string, verify: () => Promise<number | null>) {
        if (has(key, now())) return "local";

        // 远端复查时不持有事务。每批只清理一次，命中仍逐项检查两个时间边界。
        const expires = await verify();
        const checked = now();
        const until = checked + freshnessMs;
        if (!Number.isSafeInteger(checked) || !Number.isSafeInteger(until) || (expires !== null && (!Number.isSafeInteger(expires) || expires <= checked))) throw Error("object lifetime");
        if (!pruned) {
          prune.run(checked, checked);
          pruned = true;
        }
        remember.run(scopedId(scope, key), checked, until, expires);
        return "verified";
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
