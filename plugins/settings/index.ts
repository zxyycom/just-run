import { homedir } from "node:os";
import { basename, join, relative, resolve as absolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isMap, isNode, isScalar, parseDocument } from "yaml";
import { object, type Json } from "../../src/model.ts";
import { isDeviceName } from "../../src/package-name.ts";
import parseYaml from "../yaml.ts";
import { compileSettings, scopes, type Scope, type Values } from "./contract.ts";
import { editDraft } from "./editor.ts";
import { initialize, read, save } from "./files.ts";

type Context = {
  cwd?: string;
  home?: string;
  jrHome?: string;
  env?: Record<string, string | undefined>;
  profile?: string;
};

function paths(id: string, { cwd = process.cwd(), home = homedir(), jrHome, env = process.env, profile }: Context) {
  if (profile !== undefined && (typeof profile !== "string" || !/^[\w-]{1,64}$/.test(profile) || isDeviceName(profile))) {
    throw Error("profile 需要有效配置名，只允许 1–64 位字母、数字、下划线或连字符");
  }
  const roots = {
    global: absolute(cwd, jrHome ?? (env.JR_HOME || join(home, ".jr")), "settings"),
    user: absolute(cwd, home, ".config/jr/settings"),
    directory: absolute(cwd, ".jr-settings"),
  };
  if (!relative(roots.global, roots.user)) throw Error("JR_HOME 的全局设置目录与用户设置目录重叠");
  const name = profile === undefined ? "settings" : join("profiles", profile);
  return (scope: Scope) => {
    const base = join(roots[scope], id, name);
    return { file: base + ".yaml", schemaFile: base + ".schema.json" };
  };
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
  const contract = compileSettings(declaration);
  const { id } = contract;
  const { profile, env = process.env } = context;
  const location = paths(id, context);

  function selected(scope: Scope) {
    const validate = contract.fileLayer(scope);
    const { file } = location(scope);
    const original = read(file);
    if (profile !== undefined && original === undefined) throw Error(file + "：未找到指定的 profile，请先 init");
    return { file, validate, original, text: original ?? "" };
  }

  async function resolve(explicit?: Values) {
    const layers: Partial<Record<Scope, Values>> = {};
    for (const scope of scopes) {
      const { file } = location(scope);
      const text = read(file);
      if (text !== undefined) layers[scope] = parseLayer(file, text);
    }
    if (profile !== undefined && !Object.keys(layers).length) throw Error("未找到指定的 profile，请先 init");
    return contract.resolve(layers, env, explicit);
  }

  return {
    id,
    schema: contract.fileSchema,
    async init(scope: Scope) {
      const schema = contract.fileSchema(scope);
      const { file, schemaFile } = location(scope);
      const text = template(schemaFile, schema.properties);
      initialize(file, text, schemaFile, JSON.stringify(schema, null, 2) + "\n");
      return { file, schemaFile };
    },
    async set(scope: Scope, field: string, text: string) {
      const { file, validate, original, text: current } = selected(scope);
      const expected = validate(file, parseLayer(file, current), { field, text });
      save(file, original, patch(file, current, field, expected));
      return { file };
    },
    async edit(scope: Scope) {
      const { file, validate, original, text } = selected(scope);
      const next = await editDraft(file, text);
      if (next === undefined || next === text) return { file, changed: false };
      validate(file, parseLayer(file, next));
      save(file, original, next);
      return { file, changed: true };
    },
    async check(scope?: Scope) {
      if (scope === undefined) {
        await resolve();
        return { ok: true };
      }
      const { file, validate, text } = selected(scope);
      validate(file, parseLayer(file, text));
      return { ok: true, scope, file };
    },
    resolve,
  };
}
