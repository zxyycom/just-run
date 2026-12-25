import { dirname, resolve } from "node:path";
import { checkName } from "../contracts/model.ts";
import { readDocument } from "../project/config.ts";
import { claimStdin, stdinText, type Stdin } from "../inputs/source.ts";
import { maxDocumentBytes, parseRequest } from "../dsl/request.ts";

// JR 自己的命令选择何时读请求。读入后才由对应的执行入口解释 DSL。
export async function readCommandInput(file: string, stdin: Stdin = { open: () => process.stdin }) {
  if (file !== "-") return readDocument(file);
  claimStdin(stdin, "请求文档");
  const text = await stdinText(stdin, maxDocumentBytes);
  if (!text.length) throw new Error("标准输入：请求文档为空");
  try {
    return parseRequest(text, "yaml");
  } catch (cause) {
    throw new Error("标准输入：" + (cause instanceof Error ? cause.message : "无法解析 YAML 或 JSON"), { cause });
  }
}

// run / preview / batch submit 共用。两位置参数仍是动作名和原样字符串。
export async function readInvocation(
  target: string, input?: string, cwd = process.cwd(), stdin: Stdin = { open: () => process.stdin },
) {
  if (input !== undefined) {
    checkName(target, "target");
    if (typeof input !== "string") throw new Error("input：需要原样字符串");
    return { request: { run: { ["$" + target]: input } }, base: cwd, stdin };
  }
  if (typeof target !== "string" || !target.trim() || target.includes("\0")) throw new Error("target：需要请求文件路径");
  const file = target === "-" ? target : resolve(cwd, target);
  const base = file === "-" ? cwd : dirname(file);
  return { request: await readCommandInput(file, stdin), base, stdin };
}
