import { resolve } from "node:path";
import { bindingOptions } from "@just-run/actions/read";
import { checkSchemas } from "@just-run/schema";
import type { Quotas } from "@just-run/contracts";
import { object } from "@just-run/contracts/values";
import declarations from "@just-run/declarations/generate";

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

// 普通构建与共享动作模块都需要把作者文件中的契约写成独立元数据。
export async function actionMetadata(base: string, spec: Record<string, unknown>, at: string, limits?: Quotas) {
  const options = "declaration" in spec ? declarationOptions(base, spec, at) : spec;
  const binding = await bindingOptions(options, base, at, limits);
  checkSchemas(binding, at);
  const { schema, resultSchema, callbacks, readOnly } = binding;
  return { readOnly, fields: { ...options, schema, resultSchema, callbacks } };
}
