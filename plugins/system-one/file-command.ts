import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { Ajv } from "ajv";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";
import { loadMagpie, optionalMagpie } from "./magpie.ts";
import { observer } from "./metrics.ts";
import decide, { inspect, inspectMedia } from "./src/action.ts";
import { questionSchema } from "./src/discovery.ts";
import { match } from "./src/match.ts";
import { checkSchema } from "./src/request.ts";

type FileInput = { file: string };
type Command = {
  cli: { cwd: string; stdin(): AsyncIterable<Uint8Array | string> };
  signal: AbortSignal;
};
const ajv = new Ajv();

// 只有单次命令由 Magpie 约束账户别名。JR 动作保留调用方通道的选择权。
export async function singleSchema(input: { kind?: string }) {
  if (input.kind !== undefined) return questionSchema(input);
  const { via: _via, onAttempt: _onAttempt, account: _account, ...properties } = checkSchema.properties;
  const magpie = await optionalMagpie();
  return structuredClone({
    ...checkSchema,
    title: "System One 单次输入",
    ...(!magpie && { description: "未安装 @just-run/magpie，不接受 account，不能使用 run 发送。" }),
    properties: magpie ? { ...properties, account: magpie.accountSchema } : properties,
  });
}

// 单次文档是数据。命令行决定是否发送，文件和管道都不能注入 JR 动作。
async function readInput({ file }: FileInput, { cli, signal }: Command): Promise<unknown> {
  signal.throwIfAborted();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const source = file === "-" ? cli.stdin() : createReadStream(resolve(cli.cwd, file), { signal });
    for await (const chunk of source) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 1024 * 1024) throw new Error();
      chunks.push(bytes);
    }
  } catch {
    signal.throwIfAborted();
    throw new Error("System One：无法读取输入，请检查文件或标准输入，最多 1 MiB");
  }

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

async function single(input: FileInput, ctx: Command) {
  const data = await readInput(input, ctx);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("System One：需要单次输入对象");
  if ("run" in data || "tasks" in data || "variants" in data) {
    throw new Error("这是 Just Run 请求，请在项目目录用 global-jr preview 或 global-jr run");
  }
  if (Object.hasOwn(data, "via") || Object.hasOwn(data, "onAttempt")) {
    throw new Error("单次命令只使用 Magpie；自定义 via 或 onAttempt 请使用 JR 请求");
  }
  if ("account" in data) {
    const { accountSchema } = await loadMagpie("account 校验");
    if (!ajv.validate(accountSchema, data.account)) {
      throw new Error("System One：account 格式无效，请用 jr-magpie accounts 查看可选别名");
    }
  }
  return { ...data, via: { "$magpie.native": {} } };
}

export async function matchFile(input: FileInput, ctx: Command) {
  return match(await readInput(input, ctx));
}

export async function checkFile(input: FileInput, ctx: Command) {
  return inspect(await single(input, ctx));
}

export async function checkMediaFile(input: FileInput, ctx: Command) {
  return inspectMedia(await single(input, ctx), ctx.signal);
}

export async function runFile(input: FileInput, ctx: Command) {
  const request = await single(input, ctx);
  const { default: native } = await loadMagpie("run");
  return decide(request, wire => native(wire, { signal: ctx.signal }), ctx.signal, observer());
}
