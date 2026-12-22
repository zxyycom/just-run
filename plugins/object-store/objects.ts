import { confirmed, objectKey, openIndex } from "./confirm.ts";
import type { localBatch, ObjectInfo } from "./originals.ts";
import type { Store, Target } from "./r2.ts";
import { reference, uniqueMetadata, type ObjectRef } from "./references.ts";

type IndexConfig = { file: string; scope: string };

async function ensure<T extends ObjectInfo>(
  entries: T[], verify: (entry: T, signal: AbortSignal) => Promise<number>, signal: AbortSignal, config: IndexConfig,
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
      if (!index.has(objectKey(entry), now)) throw Error("confirmation expired");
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

// 打开签名器和异步签名都可能消耗确认余量；整批签完且仍有效才交付。
export async function signConfirmed(
  items: ObjectInfo[], signer: Pick<Store, "sign">, signal: AbortSignal, config: IndexConfig,
) {
  const unique = uniqueMetadata(items);
  function check() {
    signal.throwIfAborted();
    if (confirmed(config.file, config.scope, unique).length !== unique.length) throw Error("对象确认已失效，请先 resolve");
  }
  check();
  const links = new Map<string, string>();
  try {
    for (const { sha256 } of unique) {
      links.set(sha256, await signer.sign(sha256));
      signal.throwIfAborted();
    }
  } catch {
    signal.throwIfAborted();
    throw Error("对象签名失败，请核对目标配置");
  }
  check();
  return links;
}

// 引用只能复查已有对象。缺失时由持有原件的调用方决定是否重新准备。
export async function verifyReferences(
  refs: ObjectRef[], store: Pick<Store, "inspect">, signal: AbortSignal, config: IndexConfig,
) {
  const unique = uniqueMetadata(refs);
  const stats = await ensure(unique, ({ sha256, size, mediaType }, stop) =>
    store.inspect(sha256, size, stop, mediaType), signal, config);
  return {
    files: refs.length, distinct: unique.length, bytes: unique.reduce((sum, item) => sum + item.size, 0),
    ...stats, objects: refs, keys: refs.map(ref => ref.key),
  };
}

export function prepareObjects({ summary, unique, order }: Awaited<ReturnType<typeof localBatch>>) {
  async function prepare(store: Pick<Store, "confirm">, signal: AbortSignal, config: IndexConfig) {
    const stats = await ensure([...unique.values()], ({ sha256, bytes, mediaType }, stop) =>
      store.confirm(sha256, bytes, stop, mediaType), signal, config);
    return { ...summary, ...stats };
  }
  function describe(target: Target) {
    return order.map(hash => {
      const item = unique.get(hash)!;
      return reference(target, hash, item.size, item.mediaType);
    });
  }
  return { summary, describe, prepare };
}
