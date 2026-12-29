import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import type { Json } from "@just-run/contracts";
import { documentValue } from "./document-value.ts";
import parseYaml from "./yaml.ts";

export { documentValue };

// 清单、请求和回执共用 JSON 键约束；大小和业务结构由各自的入口校验。
export function parseJson(text: string): Json {
  let value: Json;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    if (!(cause instanceof SyntaxError)) throw cause;
    // 原生诊断可能包含原文。错误只带格式，不把输入带进日志。
    throw new SyntaxError("文本不是有效的 JSON");
  }

  // 语法已由 JSON.parse 确认。顺序跳过字符串，避开长回执上重复正则分组的栈开销。
  const stack: Set<string>[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") stack.push(new Set());
    else if (text[i] === "}") stack.pop();
    else if (text[i] === '"') {
      const start = i;
      let escaped = false;
      while (text[++i] !== '"') {
        if (text[i] === "\\") { escaped = true; i++; }
      }
      const end = i;
      while (text.charCodeAt(i + 1) <= 32) i++;
      if (text[i + 1] !== ":") continue;
      // 只解码带转义的键。普通键的原文已是判重用的名字，例如 id 与 \u0069d。
      const keys = stack[stack.length - 1];
      const key: string = escaped ? JSON.parse(text.slice(start, end + 1)) : text.slice(start + 1, end);
      if (keys.has(key)) throw new Error("JSON 位置 " + start + "：重复键");
      keys.add(key);
    }
  }
  return value;
}

export const maxDocumentBytes = 1024 * 1024;

export function parseRequest(text: string, format: "yaml" | "json"): Json {
  if (Buffer.byteLength(text) > maxDocumentBytes) throw new Error("请求文本超过 1 MiB");
  try {
    return format === "json" ? documentValue(parseJson(text)) : parseYaml(text);
  } catch (error) {
    if (format === "json" && error instanceof SyntaxError) throw new Error("请求不是有效的 JSON", { cause: error });
    if (error instanceof RangeError) throw new Error("请求结构过深或过大", { cause: error });
    throw error;
  }
}

async function readParsed(path: string, parse: (text: string) => Json): Promise<Json> {
  try {
    return parse(await readFile(path, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : "格式错误";
    throw new Error("无法读取或解析 " + path + "：" + reason, { cause: error });
  }
}

// 工具报告和包元数据只按 JSON 读取，由调用方校验各自的结构。
export function readJson(path: string): Promise<Json> {
  return readParsed(path, parseJson);
}

export async function readDocument(path: string): Promise<Json> {
  const ext = extname(path).toLowerCase();
  if (ext !== ".json" && ext !== ".yaml" && ext !== ".yml") {
    throw new Error(path + "：请使用 .yaml、.yml 或 .json 文件");
  }
  return readParsed(path, text => parseRequest(text, ext === ".json" ? "json" : "yaml"));
}
