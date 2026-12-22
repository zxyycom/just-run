import { prepareObjects, signConfirmed, verifyReferences } from "./objects.ts";
import { FileInputError, localBatch, localPaths } from "./originals.ts";
import { bindR2, StorageError, type Credentials, type Store } from "./r2.ts";
import { references } from "./references.ts";
import { destination } from "./settings.ts";

export type Source = { paths: string[] } | { manifest: unknown } | { receipt: unknown };

// 每批共用一个截止时间和一次惰性绑定。仅准备或复查且全命中时不取凭据。
export function localStore(env: NodeJS.ProcessEnv, signal?: AbortSignal, credentials?: Credentials) {
  signal?.throwIfAborted();
  const target = destination(env);
  const deadline = AbortSignal.timeout(60_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let client: Store | undefined;
  const open = () => client ??= bindR2(target, credentials);
  const remote: Pick<Store, "inspect" | "confirm"> = {
    inspect: (...args) => open().inspect(...args),
    confirm: (...args) => open().confirm(...args),
  };

  function checkCancellation(input: Source) {
    signal?.throwIfAborted();
    if (deadline.aborted) {
      const retry = "receipt" in input ? "用原回执重新 resolve" : "用同一版本原件重新 prepare";
      throw Error("对象存储执行超时，请" + retry);
    }
  }

  async function prepare(input: Source) {
    const source = "receipt" in input ? references(input.receipt, target) : input;
    try {
      if ("objects" in source) return await verifyReferences(source, remote, stop, target);
      const originals = "paths" in source
        ? await localPaths(source.paths, env.OBJECT_STORE_ROOT, stop)
        : await localBatch(source.manifest, env, stop);
      return await prepareObjects(originals, remote, stop, target);
    } catch (error) {
      checkCancellation(input);
      if (error instanceof FileInputError || error instanceof StorageError) throw error;
      if (error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR") {
        throw Error("无法读写本机确认索引，请核对 OBJECT_STORE_INDEX 所在目录、权限及占用");
      }
      throw Error("未全部确认，请核对本机确认索引和对象清理期限");
    }
  }

  async function links(source: Source) {
    const { objects } = await prepare(source);
    checkCancellation(source);
    try {
      const signed = await signConfirmed(objects, open(), stop, target);
      return objects.map(ref => signed.get(ref.sha256)!);
    } catch (error) {
      checkCancellation(source);
      throw error;
    }
  }

  return { prepare, links };
}
