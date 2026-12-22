import { createReadStream } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type { CliContext, Context, Json } from "../../src/model.ts";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { linkLocal, prepareLocal } from "./local.ts";
import { localBatch } from "./originals.ts";
import { storageProfile } from "./settings.ts";

type Command = { cli: CliContext; signal: AbortSignal };
type Selection = { profile?: string; env?: boolean };
type Manifest = Selection & { file: string };

function cliEnvironment({ profile, env }: Selection, { cli, signal }: Command) {
  signal.throwIfAborted();
  if (env) return process.env;
  // Windows 环境变量名不区分大小写；配置文件与宿主绑定互不补齐。
  const inherited = Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("OBJECT_STORE_"));
  return { ...Object.fromEntries(inherited), OBJECT_STORE_ROOT: cli.cwd, ...storageProfile(profile) };
}

// 清单是数据，不展开动作；原件由存储执行端按绑定的根目录读取。
async function manifest({ file }: Manifest, { cli, signal }: Command): Promise<unknown> {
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
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    const doc = parseDocument(text, { prettyErrors: false, resolveKnownTags: false, uniqueKeys: false });
    if (!doc.contents || doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== "1.2") throw Error();
    visit(doc, {
      Node(_, node) {
        if (isAlias(node) || node.anchor || node.tag) throw Error();
        if (!isMap(node)) return;
        const keys = new Set<string>();
        for (const { key } of node.items) {
          if (!isScalar(key) || typeof key.value !== "string" || keys.has(key.value)) throw Error();
          keys.add(key.value);
        }
      },
    });
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    signal.throwIfAborted();
    throw Error("无法读取清单，请核对文件或标准输入（单份 UTF-8 JSON/YAML，最多 512 KiB）");
  }
}

export function put(input: Selection & { paths: string[] }, ctx: Command) {
  return prepareLocal(import.meta.dirname, "put", input.paths, ctx.signal, cliEnvironment(input, ctx));
}

export async function checkFiles(input: Manifest, ctx: Command) {
  const env = cliEnvironment(input, ctx);
  return localBatch(await manifest(input, ctx), env).summary;
}

export async function prepareFiles(input: Manifest, ctx: Command) {
  const env = cliEnvironment(input, ctx);
  return prepareLocal(import.meta.dirname, "prepare", await manifest(input, ctx), ctx.signal, env);
}

export async function resolveFiles(input: Manifest, ctx: Command) {
  const env = cliEnvironment(input, ctx);
  return prepareLocal(import.meta.dirname, "resolve", await manifest(input, ctx), ctx.signal, env);
}

export async function url(input: Manifest, ctx: Command) {
  const env = cliEnvironment(input, ctx);
  return linkLocal(import.meta.dirname, await manifest(input, ctx), ctx.signal, env);
}

// 直接数组可逐项取槽；只读动作返回的数组是数据，不再解释其中的调用表达式。
async function originalsInput({ files }: { files: Json }, ctx: Context) {
  ctx.signal.throwIfAborted();
  if (!Array.isArray(files)) return { files: await ctx.get(files) };
  const entries: Json[] = [];
  for (const file of files) {
    ctx.signal.throwIfAborted();
    entries.push(await ctx.get(file));
  }
  return { files: entries };
}

export async function check(input: { files: Json }, ctx: Context) {
  const batch = await originalsInput(input, ctx);
  ctx.signal.throwIfAborted();
  return localBatch(batch, process.env).summary;
}

export async function prepare(input: { files: Json }, ctx: Context) {
  return prepareLocal(import.meta.dirname, "prepare", await originalsInput(input, ctx), ctx.signal);
}

export async function resolve(input: { objects: Json }, ctx: Context) {
  const objects = await ctx.get(input.objects);
  return prepareLocal(import.meta.dirname, "resolve", { ...input, objects }, ctx.signal);
}
