import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { inspect } from "./src/inspect.ts";
import { questionSchema } from "./src/discovery.ts";
import { checkSchema } from "./src/request.ts";

export type FileInput = { file: string };
export type CommandContext = {
  cli: { cwd: string; stdin(): AsyncIterable<Uint8Array | string> };
  signal: AbortSignal;
};

export function singleSchema(input: { kind?: string }) {
  if (input.kind !== undefined) return questionSchema(input);
  const { via: _via, onAttempt: _onAttempt, ...properties } = checkSchema.properties;
  const { callback: _callback, ...definitions } = checkSchema.definitions;
  return structuredClone({
    ...checkSchema,
    title: "System One 单次输入",
    properties,
    definitions,
  });
}

// 单次文档是数据。命令行决定是否发送，文件和管道都不能注入 JR 动作。
export async function readDocument({ file }: FileInput, { cli, signal }: CommandContext): Promise<unknown> {
  signal.throwIfAborted();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const source = file === "-" ? cli.stdin() : createReadStream(resolve(cli.cwd, file), { signal });
    for await (const chunk of source) {
      signal.throwIfAborted();
      size += Buffer.byteLength(chunk);
      if (size > 1024 * 1024) throw new Error();
      chunks.push(Buffer.from(chunk));
    }
  } catch {
    signal.throwIfAborted();
    throw new Error("System One：无法读取输入，请检查文件或标准输入，最多 1 MiB");
  }

  signal.throwIfAborted();
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
    const doc = parseDocument(text, { prettyErrors: false, resolveKnownTags: false, uniqueKeys: false });
    if (doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== "1.2") throw new Error();
    visit(doc, {
      Node(_, node) {
        if (isAlias(node) || node.anchor || node.tag) throw new Error();
        if (!isMap(node)) return;
        const keys = new Set<string>();
        for (const { key } of node.items) {
          if (!isScalar(key) || typeof key.value !== "string" || keys.has(key.value)) throw new Error();
          keys.add(key.value);
        }
      },
    });
    return doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new Error("System One：需要单份 UTF-8 JSON 或 YAML，键必须为唯一字符串，不支持标签和锚点");
  }
}

export async function readSingleInput(input: FileInput, ctx: CommandContext) {
  const data = await readDocument(input, ctx);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("System One：需要单次输入对象");
  if ("run" in data || "tasks" in data || "variants" in data) {
    throw new Error("这是 Just Run 请求，请在项目目录用 global-jr preview 或 global-jr run");
  }
  if (Object.hasOwn(data, "via") || Object.hasOwn(data, "onAttempt")) {
    throw new Error("单次命令不接受 via 或 onAttempt；自定义动作请使用 JR 请求");
  }
  return data;
}

export async function checkFile(input: FileInput, ctx: CommandContext) {
  return inspect(await readSingleInput(input, ctx));
}
