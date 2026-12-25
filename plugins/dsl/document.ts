import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Json } from "@just-run/contracts";
import { parseRequest } from "./request.ts";

export async function readDocument(path: string): Promise<Json> {
  const ext = extname(path).toLowerCase();
  if (ext !== ".json" && ext !== ".yaml" && ext !== ".yml") {
    throw new Error(path + "：请使用 .yaml、.yml 或 .json 文件");
  }
  try {
    return parseRequest(await readFile(path, "utf8"), ext === ".json" ? "json" : "yaml");
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : "格式错误";
    throw new Error("无法读取或解析 " + path + "：" + reason, { cause: error });
  }
}
