import { isStringArray, object, text, type Context, type Json } from "@just-run/contracts";

type DirectoryInput = { directory?: unknown; project?: unknown };

// 旧 project 在不同入口分别指目录或作者调用；不修改原请求，也不按值猜测用途。
export function optionalDirectory(input: DirectoryInput) {
  const legacy = Object.hasOwn(input, "project");
  if (legacy && Object.hasOwn(input, "directory")) throw new Error("directory 与 project 不能同时指定");
  const value = legacy ? input.project : input.directory;
  return value === undefined ? undefined : text(value, "directory");
}

export function requireDirectory(input: DirectoryInput) {
  const directory = optionalDirectory(input);
  if (directory === undefined) throw new Error("directory：需要项目目录");
  return directory;
}

export async function readInvocation(input: Record<string, Json>, ctx: Context) {
  const legacy = Object.hasOwn(input, "project");
  if (legacy && Object.hasOwn(input, "invocation")) throw new Error(ctx.action + "：invocation 与 project 不能同时指定");
  const value = await ctx.get(legacy ? input.project : input.invocation);
  if (!object(value) || typeof value.file !== "string" || !isStringArray(value.args)) {
    throw new Error(ctx.action + "：invocation 需要清单路径和参数数组");
  }
  return { file: value.file, args: value.args };
}
