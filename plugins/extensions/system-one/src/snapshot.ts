import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import * as v from "valibot";
import { settingLabel, systemOneSettings } from "../settings.ts";

// 只有宿主能选文件；读取失败不回显本机路径或文件内容。
export async function readSnapshot<Schema extends v.GenericSchema>(
  field: "modelsSnapshot" | "aaSnapshot", label: string, schema: Schema, settings = systemOneSettings(),
) {
  const file = (await settings.read(field))[field]?.trim();
  if (!file) return;
  if (!isAbsolute(file)) throw new Error(settingLabel(field) + " 需要绝对路径");
  let data: unknown;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new Error("无法读取" + label + "，请检查 " + settingLabel(field) + " 和 JSON 格式");
  }
  const parsed = v.safeParse(schema, data);
  if (!parsed.success) throw new Error(label + "字段无效：" + v.getDotPath(parsed.issues[0]));
  return parsed.output;
}
