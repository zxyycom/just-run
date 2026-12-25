import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { absent, regularFile } from "./index.ts";

export async function readText(file: string) {
  if (await regularFile(file)) return readFile(file, "utf8");
}

export async function replace(file: string, data: string) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, data, { flag: "wx", flush: true });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(absent);
  }
}
