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
  // baseDir 可由调用端补入；若签名显式绑定了它，仍必须是单值字符串。
  const args = new Map([["baseDir", true]]);
  for (const arg of scope.positional) args.set(arg.field, !arg.many);
  for (const option of scope.options.values()) args.set(option.field, option.type === "string");
  for (const [field, kind] of Object.entries(value)) {
    const location = at + ".inputFields." + field;
    if (!field.trim() || (!document && !args.get(field))) {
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

async function inputPath(field: string, kind: "file" | "directory" | "path", value: Json, root: string) {
  const at = field + "（基准 " + root + "）";
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error(at + "：需要非空路径");
  const path = resolve(root, value);
  if (kind === "path") return path;
  const info = await stat(path).catch(() => undefined);
  if (!(kind === "file" ? info?.isFile() : info?.isDirectory())) {
    throw new Error(at + "：" + (kind === "file" ? "文件" : "目录") + "不可用");
  }
  return path;
}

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
  let capture: { field: string; kind: "file" | "text" } | undefined;
  for (const [field, kind] of fields) {
    if (!Object.hasOwn(data, field)) continue;
    const value = data[field];
    if (kind === "text" && typeof value !== "string") throw new Error(field + " 需要字符串");
    if (value === "-" && (kind === "file" || kind === "text")) {
      claimStdin(stdin, field);
      capture = { field, kind };
    }
  }
  let optionBase = cwd;
  if (fields.has("baseDir")) {
    const override = Object.hasOwn(args, "baseDir");
    const value = Object.hasOwn(data, "baseDir") ? data.baseDir : ".";
    base = await inputPath("baseDir", "directory", value, override ? cwd : base);
    data.baseDir = base;
    if (override) optionBase = base;
  }
  for (const [field, kind] of fields) {
    if (field === "baseDir" || field === capture?.field || kind === "text" || !Object.hasOwn(data, field)) continue;
    data[field] = await inputPath(field, kind, data[field], Object.hasOwn(args, field) ? optionBase : base);
  }
  if (capture === undefined) return consume(data);
  const { field, kind } = capture;
  if (kind === "file") {
    return withStdinFile(stdin, path => {
      data[field] = path;
      return consume(data);
    });
  }
  data[field] = await stdinText(stdin);
  return consume(data);
}
