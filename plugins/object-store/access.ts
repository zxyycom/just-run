import { confirmed, requireConfirmed } from "./confirm.ts";
import { objectStoreClient } from "./local.ts";
import { signConfirmed } from "./objects.ts";
import type { ObjectInfo } from "./originals.ts";
import { checkCount, defaultLimits, defaultTTLSeconds, storagePolicy, type PolicyOptions } from "./policy.ts";
import { bindR2, type Credentials, type Store } from "./r2.ts";
import { checkedMetadata, references } from "./references.ts";
import { destination, storageTarget } from "./settings.ts";

export { destination };
export { identify, maxBytes } from "./originals.ts";

type Binding = ReturnType<typeof destination>;
type LocalBinding = Omit<Binding, "policy"> & { policy?: Binding["policy"] };
type Signer = Pick<Store, "sign">;
type Open<C> = (config: C) => Signer | Promise<Signer>;
type Options = {
  account: string; bucket: string; prefix: string; scope: string; index: string; root?: string; blobs?: string;
} & Partial<Credentials> & PolicyOptions;

// 受信进程只交付单项。凭据不放进目标、原件清单或可复用回执。
export function createObjectStore(options: Options) {
  const { account, bucket, prefix, scope, index, root = process.cwd(), blobs, accessKeyId, secretAccessKey } = options;
  const files = { OBJECT_STORE_ROOT: root, OBJECT_STORE_BLOBS: blobs };
  const policy = storagePolicy(options);
  const credentials = accessKeyId === undefined && secretAccessKey === undefined
    ? undefined : { accessKeyId: accessKeyId ?? "", secretAccessKey: secretAccessKey ?? "" };
  return objectStoreClient(signal => {
    signal?.throwIfAborted();
    const target = storageTarget({ account, bucket, prefix, scope, index },
      "对象存储目标无效，请核对 account、bucket、prefix、scope 和本机 index 绝对路径", policy);
    return { target, files, credentials };
  });
}

export async function confirmedLinks<C extends LocalBinding>(
  items: ObjectInfo[], config: C, signal: AbortSignal, mode: "all" | "hits",
  open?: Open<C>,
) {
  signal.throwIfAborted();
  if (!items.length) return new Map<string, string>();
  const limits = config.policy ?? defaultLimits;
  checkCount(items.length, limits);
  return signLocal(checkedMetadata(items, limits).unique, config, signal, mode, open);
}

// 按内容查找可只取命中项，按引用交付则要求全部命中。签名器打开期间确认可能过期。
async function signLocal<C extends LocalBinding>(
  unique: ObjectInfo[], config: C, signal: AbortSignal, mode: "all" | "hits", open: Open<C> = bindR2,
) {
  const ttl = config.policy?.linkSeconds() ?? defaultTTLSeconds;
  if (mode === "all") requireConfirmed(config.file, config.scope, unique, ttl);
  const hits = mode === "all" ? unique : confirmed(config.file, config.scope, unique, ttl);
  if (!hits.length) return new Map<string, string>();
  let signer: Signer;
  try {
    signer = await open(config);
  } catch {
    signal.throwIfAborted();
    throw Error("无法打开对象签名器，请核对本机凭据和端点");
  }
  return signConfirmed(hits, signer, signal, config, ttl);
}

export async function readLinks(
  input: unknown, signal: AbortSignal, open?: Open<Binding>,
) {
  signal.throwIfAborted();
  const target = destination(process.env);
  const { objects, unique } = references(input, target);
  const links = await signLocal(unique, target, signal, "all", open);
  return objects.map(ref => links.get(ref.sha256)!);
}
