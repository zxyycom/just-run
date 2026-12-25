import { createReadStream } from "node:fs";
import { resolve as resolvePath } from "node:path";
import type { CliContext, Context, Json } from "../../packages/runtime/core/model.ts";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { environmentFiles, environmentStore, localStore, type Source } from "./local.ts";
import { checkBatch } from "./originals.ts";
import { checkCount, environmentPolicy, type Limits } from "./policy.ts";
import { selectObjectStore } from "./defaults.ts";

type Command = { cli: CliContext; signal: AbortSignal };
type Selection = { profile?: string; env?: boolean };
type Manifest = Selection & { file: string };
type Paths = Selection & { paths: string[] };
type Action = Pick<Context, "signal" | "get">;

async function cliBinding({ profile, env }: Selection, { cli, signal }: Command) {
  signal.throwIfAborted();
  return env ? environmentStore(process.env) : selectObjectStore(profile, { cwd: cli.cwd });
}

function executionBinding(signal: AbortSignal) {
  signal.throwIfAborted();
  return environmentStore(process.env);
}

// 清单是数据，不展开动作；原件由存储执行端按绑定的根目录读取。
async function manifest(file: string, { cli, signal }: Command): Promise<unknown> {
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

export async function put(input: Paths, ctx: Command) {
  return localStore(await cliBinding(input, ctx), ctx.signal).prepare({ paths: input.paths });
}

// url 只有 file 回执，share 只有 paths；两者都必须在读取或上传前拒绝终端输出。
export async function links(input: (Manifest | (Paths & { manifest?: boolean })) & { ttl?: string }, ctx: Command) {
  if (process.stdout.isTTY) throw Error("临时链接只允许输出到受信管道");
  if ("paths" in input && input.manifest && input.paths.length !== 1) throw Error("--manifest 只接受一份原件清单或 -");
  const binding = await cliBinding(input, ctx);
  async function source(): Promise<Source> {
    if ("file" in input) {
      const receipt = await manifest(input.file, ctx);
      if (!receipt || typeof receipt !== "object" || !("objects" in receipt)) throw Error("出链仅接受对象引用，请先 put 或 prepare");
      return { receipt };
    }
    return input.manifest ? { manifest: await manifest(input.paths[0], ctx) } : { paths: input.paths };
  }
  const urls = await localStore(binding, ctx.signal).links(source, input.ttl);
  return urls.join("\n") + "\n";
}

export async function checkFiles(input: Manifest, ctx: Command) {
  ctx.signal.throwIfAborted();
  const binding = input.env ? undefined : await selectObjectStore(input.profile, { cwd: ctx.cli.cwd });
  const files = binding?.files ?? environmentFiles(process.env);
  const limits = binding?.target.policy ?? environmentPolicy(process.env);
  return checkBatch(await manifest(input.file, ctx), files, ctx.signal, limits);
}

export async function prepareFiles(input: Manifest, ctx: Command) {
  const binding = await cliBinding(input, ctx);
  const files = await manifest(input.file, ctx);
  return localStore(binding, ctx.signal).prepare({ manifest: files });
}

export async function resolveFiles(input: Manifest, ctx: Command) {
  const binding = await cliBinding(input, ctx);
  const receipt = await manifest(input.file, ctx);
  return localStore(binding, ctx.signal).prepare({ receipt });
}

export async function fetchFile(input: Manifest & { output: string }, ctx: Command) {
  const binding = await cliBinding(input, ctx);
  const receipt = await manifest(input.file, ctx);
  return localStore(binding, ctx.signal).fetch(receipt, input.output, ctx.cli.cwd);
}

// 已知位置数时先查限额，避免超限批次仍逐项调用只读动作。
// 整个数组来自只读动作时，返回值直接作为数据交给清单校验。
async function originalsInput(files: Json, ctx: Action, limits: Limits) {
  ctx.signal.throwIfAborted();
  if (!Array.isArray(files)) return { files: await ctx.get(files) };
  checkCount(files.length, limits);
  const entries: Json[] = [];
  for (const file of files) {
    ctx.signal.throwIfAborted();
    entries.push(await ctx.get(file));
  }
  return { files: entries };
}

export async function check(input: { files: Json }, ctx: Action) {
  ctx.signal.throwIfAborted();
  const limits = environmentPolicy(process.env);
  const manifest = await originalsInput(input.files, ctx, limits);
  return checkBatch(manifest, environmentFiles(process.env), ctx.signal, limits);
}

export async function prepare(input: { files: Json }, ctx: Action) {
  const binding = executionBinding(ctx.signal);
  const manifest = await originalsInput(input.files, ctx, binding.target.policy);
  return localStore(binding, ctx.signal).prepare({ manifest });
}

export async function resolve(input: { objects: Json }, ctx: Action) {
  const binding = executionBinding(ctx.signal);
  const objects = await ctx.get(input.objects);
  return localStore(binding, ctx.signal).prepare({ receipt: { ...input, objects } });
}
