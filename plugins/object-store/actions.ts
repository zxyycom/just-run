import { createReadStream } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type { CliContext, Context, Json } from "../../src/model.ts";
import parseYaml from "../yaml.ts";
import { linkLocal, localBatch, prepareLocal } from "./local.ts";
import { storageProfile } from "./settings.ts";

type Command = { cli: CliContext; signal: AbortSignal };
type Manifest = { file: string };

// 清单是数据，不展开动作；原件由存储执行端按绑定的根目录读取。
async function manifest({ file }: Manifest, { cli, signal }: Command) {
  signal.throwIfAborted();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const source = file === "-" ? cli.stdin() : createReadStream(resolvePath(cli.cwd, file), { signal });
    for await (const chunk of source) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 512 * 1024) throw Error();
      chunks.push(bytes);
    }
    return parseYaml(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    signal.throwIfAborted();
    throw Error("无法读取清单，请核对文件或标准输入（单份 UTF-8 JSON/YAML，最多 512 KiB）");
  }
}

export function put({ paths, profile }: { paths: string[]; profile?: string }, { cli, signal }: Command) {
  signal.throwIfAborted();
  const config = storageProfile(profile);
  // Windows 环境变量名不区分大小写，避免继承同名的工作流绑定。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("OBJECT_STORE_")));
  return prepareLocal(import.meta.dirname, "put", paths, signal, {
    ...env, OBJECT_STORE_ROOT: cli.cwd, ...config,
  });
}

export async function checkFiles(input: Manifest, ctx: Command) {
  return localBatch(await manifest(input, ctx), process.env.OBJECT_STORE_ROOT).summary;
}

export async function prepareFiles(input: Manifest, ctx: Command) {
  return prepareLocal(import.meta.dirname, "prepare", await manifest(input, ctx), ctx.signal);
}

export async function url(input: Manifest, ctx: Command) {
  return linkLocal(import.meta.dirname, await manifest(input, ctx), ctx.signal);
}

async function materialize(value: Json, ctx: Context) {
  ctx.signal.throwIfAborted();
  const list = Array.isArray(value) ? value : await ctx.get(value);
  ctx.signal.throwIfAborted();
  return list;
}

export async function check(input: { files: Json }, ctx: Context) {
  return localBatch({ files: await materialize(input.files, ctx) }, process.env.OBJECT_STORE_ROOT).summary;
}

export async function prepare(input: { files: Json }, ctx: Context) {
  return prepareLocal(import.meta.dirname, "prepare", { files: await materialize(input.files, ctx) }, ctx.signal);
}

export async function resolve(input: { objects: Json }, ctx: Context) {
  const objects = await materialize(input.objects, ctx);
  if ("files" in input && (!Array.isArray(objects) || input.files !== objects.length)) {
    throw Error("对象数量与准备结果不符");
  }
  return prepareLocal(import.meta.dirname, "resolve", { objects }, ctx.signal);
}
