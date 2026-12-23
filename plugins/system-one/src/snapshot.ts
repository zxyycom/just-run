import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import * as v from "valibot";

// 只有宿主能选文件；读取失败不回显本机路径或文件内容。
export function readSnapshot<Schema extends v.GenericSchema>(variable: string, label: string, schema: Schema) {
  const file = process.env[variable]?.trim();
  if (!file) return;
  if (!isAbsolute(file)) throw new Error(variable + " 需要绝对路径");
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error("无法读取" + label + "，请检查 " + variable + " 和 JSON 格式");
  }
  const parsed = v.safeParse(schema, data);
  if (!parsed.success) throw new Error(label + "字段无效：" + v.getDotPath(parsed.issues[0]));
  return parsed.output;
}
