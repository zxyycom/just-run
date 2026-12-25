import { basename, isAbsolute, resolve } from "node:path";
import { download } from "./download.ts";
import { prepareObjects, signConfirmed, verifyReferences } from "./objects.ts";
import { FileInputError, localBatch, localPaths, type FileSource } from "./originals.ts";
import { bindR2, StorageError, type Credentials, type Store } from "./r2.ts";
import { references, uniqueMetadata } from "./references.ts";
import { destination } from "./settings.ts";

export type Source = { paths: string[] } | { manifest: unknown } | { receipt: unknown };
type CredentialSource = Credentials | ((signal: AbortSignal) => Promise<Credentials>);
type Files = { OBJECT_STORE_ROOT?: string; OBJECT_STORE_BLOBS?: string };
type Binding = { target: ReturnType<typeof destination>; files: Files; credentials?: CredentialSource };

export function environmentFiles(env: NodeJS.ProcessEnv): Files {
  const { OBJECT_STORE_ROOT, OBJECT_STORE_BLOBS } = env;
  return { OBJECT_STORE_ROOT, OBJECT_STORE_BLOBS };
}

export function environmentStore(env: NodeJS.ProcessEnv): Binding {
  return { target: destination(env), files: environmentFiles(env) };
}

// 每批共用一个截止时间和一次惰性绑定。仅准备或复查且全命中时不取凭据。
export function localStore({ target, files, credentials }: Binding, signal?: AbortSignal) {
  function checkCallerCancellation() {
    if (signal?.aborted && typeof credentials === "function") {
      throw new DOMException("对象存储操作已取消", "AbortError");
    }
    signal?.throwIfAborted();
  }
  checkCallerCancellation();
  const deadline = AbortSignal.timeout(60_000);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  let client: Promise<Store> | undefined;
  const open = () => client ??= (async () => {
    stop.throwIfAborted();
    const value = typeof credentials === "function" ? await credentials(stop) : credentials;
    stop.throwIfAborted();
    return bindR2(target, value);
  })();
  const remote: Pick<Store, "inspect" | "confirm"> = {
    inspect: async (...args) => (await open()).inspect(...args),
    confirm: async (...args) => (await open()).confirm(...args),
  };

  function checkCancellation(input: Source) {
    checkCallerCancellation();
    if (deadline.aborted) {
      const retry = "receipt" in input ? "用原回执重新 resolve" : "用同一版本原件重新 prepare";
      throw Error("对象存储执行超时，请" + retry);
    }
  }

  async function prepare(input: Source) {
    const source = "receipt" in input ? references(input.receipt, target) : input;
    try {
      if ("objects" in source) return await verifyReferences(source, remote, stop, target);
      await using originals = "paths" in source
        ? await localPaths(source.paths, files.OBJECT_STORE_ROOT, stop, target.policy)
        : await localBatch(source.manifest, files, stop, target.policy);
      return await prepareObjects(originals, remote, stop, target);
    } catch (error) {
      checkCancellation(input);
      if (error instanceof FileInputError || error instanceof StorageError) throw error;
      if (error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR") {
        throw Error("无法读写本机确认索引，请核对 index（环境模式为 OBJECT_STORE_INDEX）所在目录、权限及占用");
      }
      throw Error("未全部确认，请核对本机确认索引和对象清理期限");
    }
  }

  async function links(input: Source | (() => Promise<Source>), ttl?: string) {
    const ttlSeconds = target.policy.linkSeconds(ttl);
    const source = typeof input === "function" ? await input() : input;
    checkCancellation(source);
    const { objects } = await prepare(source);
    checkCancellation(source);
    try {
      const signed = await signConfirmed(uniqueMetadata(objects), target, { signal: stop, mode: "all", ttlSeconds, open });
      return objects.map(ref => signed.get(ref.sha256)!);
    } catch (error) {
      checkCancellation(source);
      throw error;
    }
  }

  // 取回只核对本次 GET 的内容，不开确认索引，也不要求分享所需的存活时间。
  async function fetch(receipt: unknown, output: string, cwd = process.cwd()) {
    const path = outputFile(output, cwd);
    requireSingleReceipt(receipt, "fetch");
    const { objects: [item] } = references(receipt, target);
    try {
      return await download(item, path, stop, async () => (await open()).read(item.sha256, stop));
    } catch (error) {
      if (deadline.aborted && !signal?.aborted && error instanceof Error && error.name === "AbortError") {
        throw Error("对象取回超时，请用原回执重新 fetch");
      }
      throw error;
    }
  }

  return { prepare, links, fetch };
}

function outputFile(output: unknown, cwd: string) {
  // resolve 会抹去末尾分隔符及点段，也可能抹去中间的非法字节。
  if (typeof output !== "string" || !output || output.includes("\0") || /^[\\/]{2}|[\\/]$/.test(output)
    || [".", ".."].includes(basename(output))) {
    throw Error("取回目标须为本机新文件路径，不能是目录");
  }
  if (process.platform === "win32" && /^[a-z]:/i.test(output) && !isAbsolute(output)) {
    throw Error("取回目标请使用完整盘符路径或相对于调用目录的文件名");
  }
  return resolve(cwd, output);
}

function requireSingleReceipt(receipt: unknown, command: "url" | "fetch") {
  if (!receipt || typeof receipt !== "object" || !("objects" in receipt)
    || !Array.isArray(receipt.objects) || receipt.objects.length !== 1) {
    throw Error(command + " 仅接受单个对象的回执");
  }
}

type LinkOptions = { ttl?: string; signal?: AbortSignal };
function linkOptions(input: LinkOptions | AbortSignal): LinkOptions {
  if (input instanceof AbortSignal) return { signal: input };
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => key !== "ttl" && key !== "signal")) throw Error("出链选项只接受 ttl 和 signal");
  if (input.signal !== undefined && !(input.signal instanceof AbortSignal)) throw Error("signal 须为 AbortSignal");
  return input;
}

export function objectStoreClient(binding: (signal?: AbortSignal) => Binding) {
  const source = (file: string | FileSource) => ({ manifest: { files: [typeof file === "string" ? { path: file } : file] } });
  return {
    async prepare(file: string | FileSource, signal?: AbortSignal) {
      return localStore(binding(signal), signal).prepare(source(file));
    },
    async share(file: string | FileSource, options: LinkOptions | AbortSignal = {}) {
      const { signal, ttl } = linkOptions(options);
      return (await localStore(binding(signal), signal).links(source(file), ttl))[0];
    },
    async url(receipt: unknown, options: LinkOptions | AbortSignal = {}) {
      const { signal, ttl } = linkOptions(options);
      requireSingleReceipt(receipt, "url");
      return (await localStore(binding(signal), signal).links({ receipt }, ttl))[0];
    },
    async fetch(receipt: unknown, output: string, signal?: AbortSignal) {
      return localStore(binding(signal), signal).fetch(receipt, output);
    },
  };
}
