import { confirmed } from "./index/confirm.ts";
import type { ObjectInfo } from "./originals.ts";
import { createSigner, objectProfile, type Store } from "./r2.ts";
import { references, uniqueMetadata } from "./references.ts";
import { destination } from "./settings.ts";

export { destination };
export { storageProfile } from "./settings.ts";
export { identify, maxBytes } from "./originals.ts";

type Binding = ReturnType<typeof destination>;
type Signer = Pick<Store, "sign">;

async function openSigner(config: Binding) {
  return createSigner(config, await objectProfile(config));
}

// 按内容查找可只取命中项，按引用交付则要求全部命中。签名器打开期间确认可能过期。
export async function confirmedLinks<C extends Binding>(
  items: ObjectInfo[], config: C, signal: AbortSignal, policy: "all" | "hits",
  open: (config: C) => Promise<Signer> = openSigner,
) {
  signal.throwIfAborted();
  const unique = uniqueMetadata(items);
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
  signal.throwIfAborted();
  if (confirmed(config.file, config.scope, hits).length !== hits.length) throw Error("对象确认已失效，请先 resolve");
  try {
    return new Map(hits.map(({ sha256 }) => [sha256, signer.sign(sha256)]));
  } catch {
    throw Error("对象签名失败，请核对目标配置");
  }
}

export async function readLinks(
  input: unknown, signal: AbortSignal, open: (target: Binding) => Promise<Signer> = openSigner,
) {
  const target = destination(process.env);
  const refs = references(input, target);
  const links = await confirmedLinks(refs, target, signal, "all", open);
  return refs.map(ref => links.get(ref.sha256)!);
}
