import { readDocument } from "../../src/config.ts";
import { parseRequest } from "../../src/request.ts";

// 帮助和普通参数不触碰标准输入。只读数据，不在这里解释请求或执行嵌套动作。
export async function readCommandInput(file: string) {
  if (file !== "-") return readDocument(file);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const part of process.stdin) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error("标准输入超过 1 MiB");
    chunks.push(chunk);
  }
  return parseRequest(Buffer.concat(chunks).toString("utf8"), "yaml");
}
