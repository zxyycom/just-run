import { resolve } from "node:path";
import { object } from "../../packages/runtime/core/model.ts";
import declarations from "../declarations/index.ts";

export function declarationOptions(base: string, spec: Record<string, unknown>, at: string) {
  const { declaration, ...options } = spec;
  if (!object(declaration) || typeof declaration.file !== "string" || !declaration.file.trim()
    || typeof declaration.export !== "string" || !declaration.export.trim()) {
    throw new Error(at + "：declaration 需要 file 与 export");
  }
  if ("schema" in options || "callbacks" in options || "slots" in options) {
    throw new Error(at + "：declaration 与手写 schema、callbacks、slots 请选择一种");
  }
  return { ...options, ...declarations({ file: resolve(base, declaration.file), export: declaration.export }) };
}
