import { resolve, dirname } from "node:path";
import { asJson } from "@just-run/contracts/json";
import { object, type Json } from "@just-run/contracts/values";

export type CommandRuntime = { module: string; file?: string; start?: string; options?: Record<string, unknown> };

export function localModule(manifest: string, path: unknown, at: string) {
  if (typeof path !== "string" || !/\.[cm]?[jt]s$/i.test(path) || /^https?:/i.test(path)) {
    throw new Error(manifest + " " + at + "：需要本地 JS/TS 入口");
  }
  return resolve(dirname(manifest), path);
}

// 命令树直接使用该运行时，并随制品携带一份供下一轮构建。只有显式声明 start 才接管启动。
export function commandRuntime(manifest: string, key: string, value: unknown): CommandRuntime {
  const at = "buildRuntime." + key;
  const spec = typeof value === "string" ? { module: value } : value;
  if (!object(spec) || Object.keys(spec).some(field => !["module", "start", "options", "file"].includes(field))) {
    throw new Error(manifest + " " + at + "：需要运行时路径或含 module 和可选 file、start、options 的对象");
  }
  const module = localModule(manifest, spec.module, at + ".module");
  const start = spec.start === undefined ? undefined : localModule(manifest, spec.start, at + ".start");
  const file = spec.file;
  if (file !== undefined && typeof file !== "string") throw new Error(manifest + " " + at + ".file：需要制品文件名");
  if (spec.options === undefined) return { module, start, file };
  const location = manifest + " " + at + ".options";
  if (!start) throw new Error(location + "：仅在声明 start 时可用");
  const options = asJson(spec.options, location);
  if (!object(options)) throw new Error(location + "：需要 JSON 对象");
  return { module, start, file, options };
}
