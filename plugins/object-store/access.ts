import { confirmed } from "./confirm.ts";
import { localStore } from "./local.ts";
import { signConfirmed } from "./objects.ts";
import type { FileSource, ObjectInfo } from "./originals.ts";
import { bindR2, type Credentials, type Store } from "./r2.ts";
import { references, uniqueMetadata } from "./references.ts";
import { destination } from "./settings.ts";

export { destination };
export { storageProfile } from "./settings.ts";
export { identify, maxBytes } from "./originals.ts";

type Binding = ReturnType<typeof destination>;
type Signer = Pick<Store, "sign">;
type Open<C> = (config: C) => Signer | Promise<Signer>;
type Options = {
  account: string; bucket: string; prefix: string; scope: string; index: string; root?: string; blobs?: string;
} & Partial<Credentials>;
type File = string | FileSource;

// 受信进程只交付单项。凭据不放进目标、原件清单或可复用回执。
export function createObjectStore(options: Options) {
  const { account, bucket, prefix, scope, index, root = process.cwd(), blobs, accessKeyId, secretAccessKey } = options;
  const env = {
    OBJECT_STORE_ACCOUNT: account, OBJECT_STORE_BUCKET: bucket, OBJECT_STORE_PREFIX: prefix, OBJECT_STORE_SCOPE: scope,
    OBJECT_STORE_INDEX: index, OBJECT_STORE_ROOT: root, OBJECT_STORE_BLOBS: blobs,
  };
  const credentials = accessKeyId === undefined && secretAccessKey === undefined
    ? undefined : { accessKeyId: accessKeyId ?? "", secretAccessKey: secretAccessKey ?? "" };
  const source = (file: File) => ({ manifest: { files: [typeof file === "string" ? { path: file } : file] } });
  return {
    async prepare(file: File, signal?: AbortSignal) {
      return localStore(env, signal, credentials).prepare(source(file));
    },
    async share(file: File, signal?: AbortSignal) {
      return (await localStore(env, signal, credentials).links(source(file)))[0];
    },
    async url(receipt: unknown, signal?: AbortSignal) {
      if (!receipt || typeof receipt !== "object" || !("objects" in receipt)
        || !Array.isArray(receipt.objects) || receipt.objects.length !== 1) throw Error("url 仅接受单个对象的回执");
      return (await localStore(env, signal, credentials).links({ receipt }))[0];
    },
  };
}

export async function confirmedLinks<C extends Binding>(
  items: ObjectInfo[], config: C, signal: AbortSignal, policy: "all" | "hits",
  open?: Open<C>,
) {
  signal.throwIfAborted();
  return signLocal(uniqueMetadata(items), config, signal, policy, open);
}

// 按内容查找可只取命中项，按引用交付则要求全部命中。签名器打开期间确认可能过期。
async function signLocal<C extends Binding>(
  unique: ObjectInfo[], config: C, signal: AbortSignal, policy: "all" | "hits", open: Open<C> = bindR2,
) {
  const hits = confirmed(config.file, config.scope, unique);
  if (policy === "all" && hits.length !== unique.length) throw Error("对象缺少有效确认，请先 resolve");
  if (!hits.length) return new Map<string, string>();
  let signer: Signer;
  try {
    signer = await open(config);
  } catch {
    signal.throwIfAborted();
    throw Error("无法打开对象签名器，请核对本机凭据和端点");
  }
  return signConfirmed(hits, signer, signal, config);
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
