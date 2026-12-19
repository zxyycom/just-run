import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { claimStdin, stdinText, withStdinFile, type Stdin } from "../../src/input-source.ts";
import { object, type Json } from "../../src/model.ts";
import type { Input, Parameters } from "./command.ts";

type Kind = "file" | "directory" | "path" | "text";
type Fields = Map<string, Kind>;

export function inputFields(value: unknown, scope: Parameters, document: boolean, at: string): Fields | undefined {
  if (value === undefined) return;
  if (!object(value)) throw new Error(at + "：inputFields 需要字段表");
  const fields: Fields = new Map();
  const args = new Set(scope.positional.filter(arg => !arg.many).map(arg => arg.field));
  for (const option of scope.options.values()) if (option.type === "string") args.add(option.field);
  for (const [field, kind] of Object.entries(value)) {
    const location = at + ".inputFields." + field;
    if (!field || (!document && field !== "baseDir" && !args.has(field))) {
      throw new Error(location + "：需要单个字符串参数");
    }
    if (kind !== "file" && kind !== "directory" && kind !== "path" && kind !== "text") {
      throw new Error(location + "：需要 file、directory、path 或 text");
    }
    if (field === "baseDir" && kind !== "directory") throw new Error(location + "：需要 directory");
    fields.set(field, kind);
  }
  return fields;
}

type Reader = (file: string, stdin: Stdin) => Promise<Json>;
type Consumer = (value: Json) => Promise<unknown>;

// 文件内字段和命令行选项各用自己的基准；只处理显式声明的顶层字段。
export async function invokeWithInputs(
  args: Input, fields: Fields | undefined, fileField: string | undefined, read: Reader | undefined,
  consume: Consumer, cwd: string, stdin: Stdin,
) {
  let document: Json = {};
  let base = cwd;
  if (fileField !== undefined) {
    const { [fileField]: value, ...options } = args;
    if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(fileField + "：需要输入文件路径");
    if (!read) throw new Error("当前运行时不支持文件输入");
    args = options;
    const file = value === "-" ? value : resolve(cwd, value);
    if (file === "-") {
      for (const [field, kind] of fields ?? []) {
        if ((kind === "file" || kind === "text") && args[field] === "-") {
          throw new Error(field + " 与请求文档重复使用标准输入");
        }
      }
    } else base = dirname(file);
    document = await read(file, stdin);
    if (!fields) return consume(document);
    if (!object(document)) throw new Error("inputFields 需要对象输入");
  }
  if (!fields) return consume(args);
  const data: Record<string, Json> = { ...document, ...args };
  const override = fields.has("baseDir") && Object.hasOwn(args, "baseDir");
  if (fields.has("baseDir")) {
    const root = override ? cwd : base;
    const value = Object.hasOwn(data, "baseDir") ? data.baseDir : ".";
    if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
      throw new Error("baseDir（基准 " + root + "）：需要非空目录");
    }
    base = resolve(root, value);
    data.baseDir = base;
  }

  let capture: string | undefined;
  for (const [field, kind] of fields) {
    if (!Object.hasOwn(data, field)) continue;
    const value = data[field];
    if (typeof value !== "string") throw new Error(field + " 需要字符串");
    if (value === "-" && (kind === "file" || kind === "text")) {
      claimStdin(stdin, field);
      capture = field;
    }
  }
  for (const [field, kind] of fields) {
    if (field === capture || kind === "text" || !Object.hasOwn(data, field)) continue;
    const root = Object.hasOwn(args, field) && !override ? cwd : base;
    const value = data[field];
    const at = field + "（基准 " + root + "）";
    if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(at + "：需要非空路径");
    const path = resolve(root, value);
    if (kind !== "path") {
      const info = await stat(path).catch(() => undefined);
      if (!(kind === "file" ? info?.isFile() : info?.isDirectory())) {
        throw new Error(at + "：" + (kind === "file" ? "文件" : "目录") + "不可用");
      }
    }
    data[field] = path;
  }
  if (capture === undefined) return consume(data);
  const field = capture;
  if (fields.get(field) === "file") {
    return withStdinFile(stdin, path => {
      data[field] = path;
      return consume(data);
    });
  }
  data[field] = await stdinText(stdin);
  return consume(data);
}
