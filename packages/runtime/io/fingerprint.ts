import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { FileHandle } from "node:fs/promises";

export async function fingerprint(source: AsyncIterable<Uint8Array>, copy?: FileHandle) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of source) {
    hash.update(chunk);
    size += chunk.byteLength;
    if (copy) await copy.writeFile(chunk);
  }
  return { sha256: hash.digest("hex"), size };
}

export async function fileSha256(path: string) {
  return (await fingerprint(createReadStream(path))).sha256;
}
