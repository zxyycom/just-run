import { objectKey, openIndex } from "./index/confirm.ts";
import { originals, type ObjectInfo } from "./originals.ts";
import type { Reader, Store, Target } from "./r2.ts";
import { reference, type ObjectRef } from "./references.ts";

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
      const key = objectKey(entry.sha256, entry.size, entry.mediaType);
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
    for (const { sha256, size, mediaType } of entries) {
      if (!index.has(objectKey(sha256, size, mediaType), now)) throw Error("confirmation expired");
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

export function signLinks(order: string[], store: Pick<Store, "sign">, signal: AbortSignal) {
  signal.throwIfAborted();
  const signed = new Map(Array.from(new Set(order), hash => [hash, store.sign(hash)] as const));
  return order.map(hash => signed.get(hash)!);
}

// 引用只能复查已有对象。缺失时由持有原件的调用方决定是否重新准备。
export async function verifyReferences(refs: ObjectRef[], store: Reader, signal: AbortSignal, config: IndexConfig) {
  const unique = new Map(refs.map(ref => [ref.sha256, ref]));
  const stats = await ensure([...unique.values()], ({ sha256, size, mediaType }, stop) =>
    store.inspect(sha256, size, stop, mediaType), signal, config);
  return { ...stats, objects: refs };
}

export function objects(files: string[], expected?: string[]) {
  return prepareObjects(originals(files, expected));
}

export function prepareObjects({ summary, unique, order }: ReturnType<typeof originals>) {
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
  async function links(store: Store, signal: AbortSignal, config: IndexConfig) {
    await prepare(store, signal, config);
    return signLinks(order, store, signal);
  }
  return { summary, describe, links, prepare };
}
