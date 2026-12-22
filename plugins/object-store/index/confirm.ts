import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { ObjectInfo } from "../originals.ts";
import { reserveMs } from "../r2.ts";

const freshnessMs = 60 * 60_000;

function sql(name: string) {
  return readFileSync(new URL(`./${name}.sql`, import.meta.url), "utf8");
}

export function objectKey(digest: string, size: number, media: string) {
  return digest + ":" + size + ":" + media;
}

function scopedId(scope: string, key: string) {
  return createHash("sha256").update(scope).update("\0").update(key).digest("hex");
}

// One read-only connection per batch. No lock held during signing or uploads.
export function unconfirmed<T extends ObjectInfo>(
  file: string, scope: string, items: T[],
) {
  if (!scope) return items;
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const hit = db.prepare(sql("hit"));
      const now = Date.now();
      return items.filter(({ sha256, size, mediaType }) =>
        !hit.get(scopedId(scope, objectKey(sha256, size, mediaType)), now, now));
    } finally {
      db.close();
    }
  } catch {
    // Missing, busy or unreadable means there is no local proof of a hit.
    return items;
  }
}

// Only a trusted adapter supplies the file and scope. The index never stores a URL.
export function openIndex(file: string, scope: string, now = Date.now) {
  if (!scope) throw Error("missing scope");
  const db = new DatabaseSync(file);
  try {
    db.exec(sql("schema"));
    const hit = db.prepare(sql("hit"));
    const remember = db.prepare(sql("remember"));
    const prune = db.prepare(sql("prune"));
    function has(key: string, at: number) {
      return !!hit.get(scopedId(scope, key), at, at);
    }
    return {
      has,
      async ensure(key: string, verify: () => Promise<number>) {
        if (has(key, now())) return "local";

        // No transaction spans the remote check. Only confirmed success can create a hit.
        const expires = await verify();
        const checked = now();
        const until = Math.min(checked + freshnessMs, expires - reserveMs);
        if (!Number.isSafeInteger(expires) || until <= checked) throw Error("object lifetime");
        prune.run(checked, checked);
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
