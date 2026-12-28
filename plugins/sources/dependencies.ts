import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { absent } from "@just-run/paths";
import { entryFields } from "@just-run/dsl";
import { readDocument } from "@just-run/dsl/document";
import type { Json } from "@just-run/contracts";
import { dependencies } from "./references.ts";
import { readRuntime } from "./release.ts";

export async function findManifest(start = process.cwd()): Promise<string | undefined> {
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    const file = join(dir, "jr.yaml");
    const info = await stat(file).catch(absent);
    if (info?.isFile()) return file;
    if (dirname(dir) === dir) return;
  }
}

export async function requireManifest() {
  const file = await findManifest();
  if (!file) throw new Error("找不到 jr.yaml，请在项目目录中运行或指定清单文件");
  return file;
}

export async function readDependencies(path: string, raw?: Json) {
  const file = resolve(path);
  const doc = entryFields(raw === undefined ? await readDocument(file) : raw, file,
    ["plugins", "devPlugins", "runtime"], [], { plugins: "byName" });
  return { file, refs: dependencies(doc, file, true), runtime: readRuntime(doc.runtime, file) };
}
