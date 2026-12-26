import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isAlias, isMap, isScalar, parseDocument, visit } from "yaml";

export type Context = {
  signal: AbortSignal;
  cli: { projectDir?: string; commandDir?: string; cwd: string; stdin(): AsyncIterable<string | Uint8Array> };
};

export type Fields = Record<string, unknown>;
export function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const maxBytes = 1024 * 1024;

async function read(source: AsyncIterable<string | Uint8Array>, name: string, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of source) {
      signal.throwIfAborted();
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > maxBytes) break;
      chunks.push(bytes);
    }
  } catch {
    signal.throwIfAborted();
    throw new Error(name + "：读取失败，请检查路径或输入流");
  }
  signal.throwIfAborted();
  if (size > maxBytes) throw new Error(name + "：输入超过 1 MiB");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new Error(name + "：需要 UTF-8");
  }
  return parseObject(text, name);
}

function parseObject(text: string, name: string) {
  // 大目录用下面的 Set 单次检查映射键，避免解析器逐对比较。
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: false, resolveKnownTags: false });
  if (!doc.contents || doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== "1.2") {
    throw new Error(name + "：需要单份 YAML 1.2 或 JSON");
  }
  visit(doc, {
    Node(_, node) {
      if (isAlias(node) || node.anchor || node.tag) throw new Error(name + "：不支持锚点、别名或标签");
      if (isScalar(node) && typeof node.value === "number" && !Number.isFinite(node.value)) {
        throw new Error(name + "：不能使用非有限数字");
      }
      if (!isMap(node)) return;
      const keys = new Set<string>();
      for (const { key } of node.items) {
        if (!isScalar(key) || typeof key.value !== "string" || keys.has(key.value)) {
          throw new Error(name + "：对象键须为唯一字符串");
        }
        keys.add(key.value);
      }
    },
  });
  const data: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!object(data)) throw new Error(name + "：需要对象");
  return data;
}

function inputName(file: string) {
  return file === "-" ? "标准输入需求" : "需求文件 " + file;
}

export async function readInput(file: string, { cli, signal }: Context) {
  signal.throwIfAborted();
  const stream = file === "-" ? cli.stdin() : createReadStream(resolve(cli.cwd, file), { signal });
  return read(stream, inputName(file), signal);
}

// 数据文件受声明方目录约束。JR 本地依赖可以有自己的项目根。
export async function localFile(name: string, { cli, signal }: Context, root = cli.projectDir ?? cli.cwd) {
  const parts = name.replace(/^\.\//, "").split("/");
  if (!/\.(?:ya?ml|json)$/i.test(name) || parts.some(p => !p || p === "." || p === ".." || /[:\\]/.test(p))) {
    throw new Error(name + "：请用项目内的 YAML/JSON 相对路径");
  }
  let path = root;
  for (const [i, part] of parts.entries()) {
    signal.throwIfAborted();
    path = join(path, part);
    const stat = await lstat(path).catch(() => {
      throw new Error(name + "：无法访问项目文件，请检查路径及读取权限");
    });
    if (stat.isSymbolicLink()) throw new Error(name + "：项目内的文件路径不能包含链接");
    const valid = i === parts.length - 1 ? stat.isFile() : stat.isDirectory();
    if (!valid) throw new Error(name + "：项目文件路径无效");
  }
  signal.throwIfAborted();
  return read(createReadStream(path, { signal }), name, signal);
}
