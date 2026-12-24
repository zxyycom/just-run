import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, resolve as absolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isNode, isScalar, parseDocument } from "yaml";
import { object, type Json } from "../../src/model.ts";
import { isDeviceName } from "../../src/package-name.ts";
import parseYaml from "../yaml.ts";
import { compileSettings, sharedDeclaration, scopes, type Scope, type Values } from "./contract.ts";
import { editDraft } from "./editor.ts";
import { initialize, read, save } from "./files.ts";
export { createProviderReader, type SettingsProviders } from "./providers.ts";

type Context = {
  cwd?: string;
  home?: string;
  jrHome?: string;
  env?: Record<string, string | undefined>;
  profile?: string;
};

function paths(id: string, { cwd = process.cwd(), home = homedir(), jrHome, env = process.env, profile }: Context,
  requiresAbsoluteRoot: (scope: Scope, shared: boolean) => boolean) {
  if (profile !== undefined && (typeof profile !== "string" || !/^[\w-]{1,64}$/.test(profile) || isDeviceName(profile))) {
    throw Error("profile 需要有效配置名，只允许 1–64 位字母、数字、下划线或连字符");
  }
  const globalHome = jrHome ?? (env.JR_HOME || undefined);
  const roots = {
    global: absolute(cwd, globalHome ?? join(home, ".jr"), "settings"),
    user: absolute(cwd, home, ".config/jr/settings"),
    directory: absolute(cwd, ".jr-settings"),
  };
  if (!relative(roots.global, roots.user)) throw Error("JR_HOME 的全局设置目录与用户设置目录重叠");
  const name = profile === undefined ? "settings" : join("profiles", profile);
  function location(scope: Scope, shared: boolean) {
    if (scope !== "directory") {
      const anchor = scope === "global" ? globalHome ?? home : home;
      // 检查原始根；Windows 上只有根分隔符的路径仍取决于调用目录所在盘符。
      const fixed = isAbsolute(anchor) && (process.platform !== "win32" || parse(anchor).root.length > 1);
      if (!fixed && requiresAbsoluteRoot(scope, shared)) {
        const setting = scope === "global" && globalHome !== undefined ? "JR_HOME" : "用户主目录";
        throw Error(scope + "：该层含不允许目录来源的字段，" + setting + "须使用绝对路径");
      }
    }
    // 插件标识不能以点开头，共用文件及其写入锁不会与专属目录同名。
    const base = shared ? join(roots[scope], ".shared") : join(roots[scope], id, name);
    return { file: base + ".yaml", schemaFile: base + ".schema.json" };
  }
  return location;
}

// 删除只在能完整保留其他节点和注释时进行；复杂 YAML 留给编辑器处理。
function remove(file: string, text: string, field: string, expected: Values) {
  const { contents, directives } = parseDocument(text, { prettyErrors: false, uniqueKeys: false });
  const unsafe = Error(file + "：无法保留原有字段或注释，请用 edit 修改");
  if (!isMap(contents)) throw unsafe;
  const index = contents.items.findIndex(pair => isScalar(pair.key) && pair.key.value === field);
  const pair = contents.items[index];
  if (!pair || !isNode(pair.key) || !pair.key.range || !isNode(pair.value) || !pair.value.range) throw unsafe;
  let start = pair.key.range[0];
  let end = pair.value.range[2];
  if (contents.flow) {
    end = pair.value.range[1];
    if (contents.items.length > 1) {
      if (index < contents.items.length - 1) {
        const next = contents.items[index + 1].key;
        if (!isNode(next) || !next.range || !/^\s*,\s*$/.test(text.slice(end, next.range[0]))) throw unsafe;
        end = next.range[0];
      } else {
        const prev = contents.items[index - 1].value;
        if (!isNode(prev) || !prev.range || !/^\s*,\s*$/.test(text.slice(prev.range[1], start))) throw unsafe;
        start = prev.range[1];
      }
    }
  } else {
    let line = text.lastIndexOf("\n", start - 1) + 1;
    if (line === 0 && text.startsWith("\uFEFF")) line++;
    if (!/^[ \t]*$/.test(text.slice(line, start))) throw unsafe;
    start = line;
  }
  const removed = text.slice(start, end);
  // 普通标量中引号内或紧邻文字的 # 是值，不是注释。多行块保持保守检查。
  if (removed.includes("#") && (!isScalar(pair.value) || pair.value.type === "BLOCK_LITERAL"
    || pair.value.type === "BLOCK_FOLDED" || text.slice(start, pair.key.range[0]).includes("#")
    || text.slice(pair.key.range[1], pair.value.range[0]).includes("#")
    || text.slice(pair.value.range[1], end).includes("#"))) throw unsafe;
  const emptyDocument = !contents.flow && contents.items.length === 1 && (directives?.docStart || directives?.docEnd);
  const replacement = emptyDocument ? "{}" + (removed.match(/\r?\n$/)?.[0] ?? "") : "";
  const next = text.slice(0, start) + replacement + text.slice(end);
  if (!isDeepStrictEqual(parseLayer(file, next), expected)) throw unsafe;
  return next;
}

function key(name: string) {
  return /^[a-z_][\w-]*$/i.test(name) && !/^(null|true|false)$/i.test(name) ? name : JSON.stringify(name);
}

function template(schemaFile: string, properties: Values) {
  const lines = ["# yaml-language-server: $schema=./" + basename(schemaFile)];
  for (const [name, field] of Object.entries(properties)) {
    if (!object(field)) continue;
    const hints = [field.description, field.type,
      Array.isArray(field.required) ? "必填 " + field.required.join("、") : "",
      field.default !== undefined ? "默认 " + JSON.stringify(field.default) : "",
      Array.isArray(field.examples) ? "示例 " + field.examples.map(v => JSON.stringify(v)).join("、") : "",
      field.minimum !== undefined ? "≥ " + field.minimum : "",
      field.maximum !== undefined ? "≤ " + field.maximum : "",
      field.enum ? "可选 " + JSON.stringify(field.enum) : "",
    ].filter(Boolean).join("，");
    if (hints) lines.push("# " + hints.replace(/[\r\n]+/g, " "));
    const example = Array.isArray(field.examples) ? field.examples[0] : undefined;
    const value = Object.hasOwn(field, "default") ? field.default : example;
    lines.push("# " + key(name) + ":" + (value === undefined ? "" : " " + JSON.stringify(value)));
  }
  return lines.join("\n") + "\n";
}

function parseLayer(file: string, text: string): Values {
  if (text.split(/\r?\n/).every(line => /^\uFEFF?[ \t]*(?:#.*)?$/su.test(line))) return {};
  let values: Json;
  try {
    values = parseYaml(text);
  } catch {
    throw Error(file + "：需要单份有效的 YAML 设置，检查语法、重复键、标签和别名");
  }
  if (!object(values)) throw Error(file + "：设置必须是字段对象");
  return values;
}

// 只替换目标节点的源文本，避免重新序列化整份 YAML 时改写注释、引号或其他字段。
function patch(file: string, text: string, field: string, expected: Values) {
  const { contents } = parseDocument(text, { prettyErrors: false, uniqueKeys: false });
  const node = isMap(contents) && contents.get(field, true);
  const encoded = JSON.stringify(expected[field]);
  const unsafe = Error(file + "：无法保留原有字段或注释，请用 edit 修改");
  let next: string;
  if (isNode(node) && node.range) {
    const [start, end] = node.range;
    const source = text.slice(start, end);
    if (source.includes("#") && (!isScalar(node) || source.includes("\n"))) throw unsafe;
    const replacement = start === end ? " " + encoded + " " : encoded;
    next = text.slice(0, start) + replacement + (source.match(/\r?\n$/)?.[0] ?? "") + text.slice(end);
  } else if (isMap(contents) && contents.flow && contents.range) {
    const start = contents.range[0] + 1;
    next = text.slice(0, start) + key(field) + ": " + encoded + (contents.items.length ? ", " : "") + text.slice(start);
  } else {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    next = text + (text && !text.endsWith("\n") ? eol : "") + key(field) + ": " + encoded + eol;
  }
  if (!isDeepStrictEqual(parseLayer(file, next), expected)) throw unsafe;
  return next;
}

export function createSettings(declaration: unknown, context: Context = {}) {
  return settings(declaration, context, false);
}

export function createSharedSettings(declarations: readonly unknown[], context: Context = {}) {
  if (context.profile !== undefined) throw Error("共用设置不能指定 profile");
  return settings(sharedDeclaration(declarations), context, true);
}

function settings(declaration: unknown, context: Context, shared: boolean) {
  const contract = compileSettings(declaration);
  const { id } = contract;
  const { profile, env = process.env } = context;
  const location = paths(id, context, contract.requiresAbsoluteRoot);

  function project(values: Values, permits: (name: string) => boolean) {
    return Object.fromEntries(Object.entries(values).filter(([name]) => permits(name)));
  }

  function selected(scope: Scope) {
    const { check, permits } = contract.fileLayer(scope);
    const { file } = location(scope, shared);
    const original = read(file);
    if (!shared && profile !== undefined && original === undefined) throw Error(file + "：未找到指定的 profile，请先 init");
    return { file, check, permits, original, text: original ?? "",
      managed: (values: Values) => shared ? project(values, permits) : values };
  }

  function resolveSync(explicit?: Values) {
    const layers: Partial<Record<Scope, Values>> = {};
    const sharedLayers: Partial<Record<Scope, Values>> = {};
    if (!shared) for (const scope of scopes) {
      if (!contract.hasFields(scope)) continue;
      const { file } = location(scope, false);
      const text = read(file);
      if (text !== undefined) layers[scope] = parseLayer(file, text);
    }
    if (!shared && profile !== undefined && !Object.keys(layers).length) throw Error("未找到指定的 profile，请先 init");
    for (const scope of scopes) {
      if (!contract.hasFields(scope, true)) continue;
      const { file } = location(scope, true);
      const text = read(file);
      if (text !== undefined) sharedLayers[scope] = parseLayer(file, text);
    }
    return contract.resolve(layers, env, explicit, sharedLayers);
  }

  async function resolve(explicit?: Values) {
    return resolveSync(explicit);
  }

  return {
    id,
    schema: contract.fileSchema,
    async init(scope: Scope) {
      const schema = contract.fileSchema(scope);
      const { file, schemaFile } = location(scope, shared);
      const text = template(schemaFile, schema.properties);
      initialize(file, text, schemaFile, JSON.stringify(schema, null, 2) + "\n");
      return { file, schemaFile };
    },
    async set(scope: Scope, field: string, text: string) {
      const { file, check, managed, original, text: current } = selected(scope);
      const values = parseLayer(file, current);
      const updated = check(file, managed(values), { field, text });
      const expected = shared ? { ...values, [field]: updated[field] } : updated;
      save(file, original, patch(file, current, field, expected));
      return { file };
    },
    async unset(scope: Scope, field: string) {
      const { file, check, permits, managed, original, text } = selected(scope);
      if (!permits(field)) throw Error("settings：未知字段或不允许从此来源设置");
      const values = parseLayer(file, text);
      if (!Object.hasOwn(values, field)) return { file, changed: false };
      const expected = { ...values };
      delete expected[field];
      check(file, managed(expected));
      save(file, original, remove(file, text, field, expected));
      return { file, changed: true };
    },
    async edit(scope: Scope) {
      const { file, check, permits, managed, original, text } = selected(scope);
      const next = await editDraft(file, text);
      if (next === undefined || next === text) return { file, changed: false };
      const after = parseLayer(file, next);
      if (shared) {
        // 当前未发现的插件字段、或当前层不归此声明管理的字段，可以留在草稿中，但不能增删改值。
        const protectedFields = (values: Values) => project(values, name => !permits(name));
        if (!isDeepStrictEqual(protectedFields(parseLayer(file, text)), protectedFields(after))) {
          throw Error(file + "：不能增删改当前声明在此层不管理的字段");
        }
      }
      check(file, managed(after));
      save(file, original, next);
      return { file, changed: true };
    },
    async check(scope?: Scope) {
      if (scope === undefined) {
        await resolve();
        return { ok: true };
      }
      const { file, check, text } = selected(scope);
      const values = parseLayer(file, text);
      // 单层检查报告本声明字段放错层；未发现插件的字段仍不由当前声明校验。
      check(file, shared ? project(values, contract.isShared) : values);
      return { ok: true, scope, file };
    },
    resolve,
    resolveSync,
  };
}
