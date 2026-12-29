import { confirmed, objectKey, openIndex, requireConfirmed } from "./confirm.ts";
import type { ObjectInfo } from "./originals.ts";
import { StorageError, type Store, type Target } from "./r2.ts";
import { reference, type references, type ObjectRef } from "./references.ts";
import type { localBatch } from "./snapshots.ts";

type IndexConfig = { file: string; scope: string };

async function ensure<T extends ObjectInfo>(
  entries: T[], verify: (entry: T, signal: AbortSignal) => Promise<number | null>, signal: AbortSignal, config: IndexConfig,
) {
  signal.throwIfAborted();
  const index = openIndex(config.file, config.scope);
  const queue = entries.values();
  const cancel = new AbortController();
  const combined = AbortSignal.any([signal, cancel.signal]);
  let localHits = 0;
  async function worker() {
    for (const entry of queue) {
      combined.throwIfAborted();
      const key = objectKey(entry);
      const result = await index.ensure(key, async () => {
        const expiry = await verify(entry, combined);
        combined.throwIfAborted();
        return expiry;
      });
      if (result === "local") localHits++;
    }
  }
  const pending = [worker(), worker()];
  try {
    await Promise.all(pending);
    signal.throwIfAborted();
    // 等待慢文件时，先命中的记录可能已经过期。
    const now = Date.now();
    for (const entry of entries) {
      if (!index.has(objectKey(entry), now)) throw new StorageError("对象确认在批处理期间失效，请重试本次操作");
    }
    return { localHits, confirmed: entries.length - localHits };
  } catch (error) {
    cancel.abort();
    await Promise.allSettled(pending);
    throw error;
  } finally {
    index.close();
  }
}

type Signer = Pick<Store, "sign">;
type Signing = {
  mode: "all" | "hits";
  ttlSeconds: number;
  signal: AbortSignal;
  open: () => Signer | Promise<Signer>;
};

// 只给去重后的有效对象取钥。取钥和签名都可能消耗确认余量，两个等待点后均须复查。
export async function signConfirmed(
  unique: ObjectInfo[], { file, scope }: IndexConfig, { mode, ttlSeconds, signal, open }: Signing,
) {
  signal.throwIfAborted();
  const items = mode === "hits" ? confirmed(file, scope, unique, ttlSeconds) : unique;
  const links = new Map<string, string>();
  if (!items.length) return links;
  function check() {
    signal.throwIfAborted();
    requireConfirmed(file, scope, items, ttlSeconds);
  }
  if (mode === "all") check();
  const signer = await open();
  check();
  try {
    for (const { sha256 } of items) {
      links.set(sha256, await signer.sign(sha256, ttlSeconds));
      signal.throwIfAborted();
    }
  } catch {
    signal.throwIfAborted();
    throw Error("对象签名失败，请核对目标配置");
  }
  check();
  return links;
}

function orderedReferences(objects: ObjectRef[]) {
  return { objects, keys: objects.map(ref => ref.key) };
}

// 引用只能复查已有对象。缺失时由持有原件的调用方决定是否重新准备。
export async function verifyReferences(
  { objects, unique, summary }: ReturnType<typeof references>,
  store: Pick<Store, "inspect">, signal: AbortSignal, config: IndexConfig,
) {
  const stats = await ensure(unique, store.inspect, signal, config);
  return { ...summary, ...stats, ...orderedReferences(objects) };
}

export async function prepareObjects(
  { summary, unique, order }: Awaited<ReturnType<typeof localBatch>>,
  store: Pick<Store, "confirm">, signal: AbortSignal, target: Target & IndexConfig,
) {
  const stats = await ensure([...unique.values()], store.confirm, signal, target);
  const objects = order.map(hash => reference(target, unique.get(hash)!));
  return { ...summary, ...stats, ...orderedReferences(objects) };
}
