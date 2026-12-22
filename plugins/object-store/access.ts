import { unconfirmed } from "./index/confirm.ts";
import type { ObjectInfo } from "./originals.ts";
import { createSigner, objectProfile, type Store } from "./r2.ts";
import { references } from "./references.ts";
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
  const links = new Map<string, string>();
  if (!items.length) return links;
  const missing = new Set(unconfirmed(config.file, config.scope, items));
  if (policy === "all" && missing.size) throw Error("对象缺少有效确认，请先 resolve");
  const hits = items.filter(item => !missing.has(item));
  if (!hits.length) return links;
  const signer = await open(config);
  signal.throwIfAborted();
  if (unconfirmed(config.file, config.scope, hits).length) throw Error("对象确认已失效，请先 resolve");
  for (const { sha256 } of hits) {
    if (!links.has(sha256)) links.set(sha256, signer.sign(sha256));
  }
  return links;
}

export async function readLinks(
  input: unknown, signal: AbortSignal, open: (target: Binding) => Promise<Signer> = openSigner,
) {
  const target = destination(process.env);
  const refs = references(input, target);
  const links = await confirmedLinks(refs, target, signal, "all", open);
  return refs.map(ref => links.get(ref.sha256)!);
}
