import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ObjectInfo } from "./originals.ts";
import { reserveMs } from "./r2.ts";

const freshnessMs = 60 * 60_000;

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
  return (key: string, atMs: number) => !!hit.get(scopedId(scope, key), atMs, atMs);
}

// 每次查询共用一个只读连接，签名期间不持锁。
export function confirmed(file: string, scope: string, items: ObjectInfo[]) {
  if (!scope || !items.length) return [];
  try {
    using db = new DatabaseSync(file, { readOnly: true });
    const has = lookup(db, scope);
    const now = Date.now();
    return items.filter(item => has(objectKey(item), now));
  } catch {
    // 索引缺失、忙碌或不可读时按未命中处理。
    return [];
  }
}

// 执行端绑定索引和授权域，索引只保存对象标识和确认区间。
export function openIndex(file: string, scope: string, now = Date.now) {
  if (!scope) throw Error("missing scope");
  const db = new DatabaseSync(file);
  try {
    db.exec(sql("schema"));
    const has = lookup(db, scope);
    const remember = db.prepare(sql("remember"));
    const prune = db.prepare(sql("prune"));
    let pruned = false;
    return {
      has,
      async ensure(key: string, verify: () => Promise<number>) {
        if (has(key, now())) return "local";

        // 远端复查时不持有事务。每批只清理一次，命中仍逐项检查两个时间边界。
        const expires = await verify();
        const checked = now();
        const until = Math.min(checked + freshnessMs, expires - reserveMs);
        if (!Number.isSafeInteger(expires) || until <= checked) throw Error("object lifetime");
        if (!pruned) {
          prune.run(checked, checked);
          pruned = true;
        }
        remember.run(scopedId(scope, key), checked, until);
        return "verified";
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
