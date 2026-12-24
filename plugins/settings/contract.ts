import { asJson } from "../../src/bindings.ts";
import { child, isStringArray, object, type Json } from "../../src/model.ts";
import { packageName } from "../../src/package-name.ts";
import { settingsSchema } from "./schema.ts";

const trusted = ["global", "user"] as const;
export const scopes = Object.freeze([...trusted, "directory"] as const);
const allSources = [...scopes, "env", "explicit"];
export type Scope = typeof scopes[number];
export type Values = Record<string, Json>;
type Origins = Record<string, string>;

function record(input: unknown, at: string): Values {
  let value;
  try {
    value = asJson(input, at);
  } catch {
    throw new Error(at + "：需要可保存的 JSON 数据");
  }
  if (!object(value)) throw new Error(at + "：设置必须是对象");
  return value;
}

function checkScope(scope: unknown) {
  if (!scopes.some(name => name === scope)) throw new Error("--scope 需要 " + scopes.join("、"));
}

function policies(settings: Values, properties: Values, secrets: Set<string>) {
  const { env = {}, sources = {} } = settings;
  if (!object(env) || !object(sources)) throw new Error("settings：env 和 sources 须为字段映射");
  const permissions = new Map<string, readonly string[]>();
  for (const name of Object.keys(properties)) permissions.set(name, secrets.has(name) ? trusted : allSources);
  for (const [field, list] of Object.entries(sources)) {
    const permitted = permissions.get(field);
    if (!permitted) throw new Error("settings.sources：未知字段");
    if (!isStringArray(list) || list.some(source => !permitted.includes(source))) {
      throw new Error(child("settings.sources", field) + "：来源无效或不受信");
    }
    permissions.set(field, list);
  }
  function allowed(field: string, source: string) {
    return permissions.get(field)?.includes(source);
  }
  const variables = new Map<string, string>();
  for (const [field, variable] of Object.entries(env)) {
    if (!allowed(field, "env")
      || typeof variable !== "string" || !/^[A-Za-z_][A-Za-z_0-9]*$/.test(variable)) {
      throw new Error("settings.env：未知字段、无效变量名或该字段不允许环境来源");
    }
    variables.set(field, variable);
  }
  return { allowed, variables };
}

// values 及每次写入均为本次调用的副本。数组整体替换；对象另记子路径，避免把未覆盖的键归到新来源。
function overlay(values: Values, incoming: Values, sources: Origins, source: string, path = "") {
  for (const [key, value] of Object.entries(incoming)) {
    const pointer = child(path, key);
    const prior = Object.hasOwn(values, key) ? values[key] : undefined;
    sources[path ? pointer : key] = source;
    let next = value;
    if (object(value)) {
      const nested = object(prior) ? prior : {};
      overlay(nested, value, sources, source, pointer);
      next = nested;
    } else if (object(prior)) forget(prior, sources, pointer);
    // 与 JSON.parse 一样把 __proto__ 当作普通数据键。
    Object.defineProperty(values, key, { value: next, enumerable: true, writable: true, configurable: true });
  }
}

function forget(values: Values, sources: Origins, path: string) {
  for (const [key, value] of Object.entries(values)) {
    const pointer = child(path, key);
    delete sources[pointer];
    if (object(value)) forget(value, sources, pointer);
  }
}

export function compileSettings(declaration: unknown) {
  const settings = record(declaration, "settings");
  if (Object.keys(settings).some(key => !["id", "fields", "schema", "env", "sources", "secrets"].includes(key))) {
    throw new Error("settings：未知声明项");
  }
  const id = packageName(settings.id, "settings.id");
  const { layer, secrets, check, complete } = settingsSchema(settings);
  const { properties } = layer;
  const { allowed, variables } = policies(settings, properties, secrets);
  const defaults: Values = {};
  for (const [name, rule] of Object.entries(properties)) {
    if (object(rule) && rule.default !== undefined) defaults[name] = rule.default;
  }
  check(defaults, "default");

  function validate(source: Scope | "explicit", values: Values, at: string = source) {
    for (const [i, name] of Object.keys(values).entries()) {
      const permitted = allowed(name, source);
      if (permitted === undefined) throw new Error(at + "：第 " + (i + 1) + " 个字段未知");
      if (!permitted) throw new Error(child(at, name) + "：不允许从此来源设置");
    }
    check(values, at);
    return values;
  }

  function decode(field: string, text: string): unknown {
    if (!Object.hasOwn(properties, field)) throw new Error("settings：未知字段");
    const rule = properties[field];
    if (typeof text !== "string") throw new Error(child("settings", field) + "：需要文本输入");
    const type = object(rule) ? rule.type : undefined;
    if (type === "string" || object(rule) && isStringArray(rule.enum)) return text;
    if (isStringArray(type) && type.includes("string") && type.every(t => t === "string" || t === "null")) {
      return type.includes("null") && text.trim() === "null" ? null : text;
    }
    try {
      return JSON.parse(text);
    } catch {
      // 未标明类型时也允许裸字符串，仍须通过单层校验。
      return text;
    }
  }

  function parseValue(field: string, text: string): Json {
    const input = record({ [field]: decode(field, text) }, child("settings", field));
    check(input, "settings");
    return input[field];
  }

  function fileSchema(scope: Scope) {
    checkScope(scope);
    const fields = Object.entries(properties).filter(([name]) => allowed(name, scope));
    return structuredClone({ ...layer, properties: Object.fromEntries(fields) });
  }

  function checkLayer(scope: Scope, input: unknown) {
    checkScope(scope);
    validate(scope, record(input, scope));
  }

  // 先选层再访问路径。YAML 入口已经检查 JSON 数据；set 只需对改后的整层做一次校验。
  function fileLayer(scope: Scope) {
    checkScope(scope);
    return (file: string, values: Values, change?: { field: string; text: string }) => {
      const at = file + "：" + scope;
      if (!change) return validate(scope, values, at);
      const { field, text } = change;
      return validate(scope, record({ ...values, [field]: decode(field, text) }, at), at);
    };
  }

  function resolve(layers: Partial<Record<Scope, Values>>, env: Record<string, string | undefined> = {}, explicit: Values = {}) {
    for (const scope of Object.keys(layers)) checkScope(scope);
    const values: Values = {};
    const sources: Origins = {};
    function apply(source: Scope | "explicit", input: unknown) {
      const layer = validate(source, record(input, source));
      overlay(values, layer, sources, source);
    }
    overlay(values, structuredClone(defaults), sources, "default");
    for (const scope of scopes) {
      if (!Object.hasOwn(layers, scope) || layers[scope] === undefined) continue;
      apply(scope, layers[scope]);
    }
    for (const [field, variable] of variables) {
      if (!Object.hasOwn(env, variable)) continue;
      const text = env[variable];
      if (text === undefined) continue;
      try {
        overlay(values, { [field]: parseValue(field, text) }, sources, "env");
      } catch {
        throw new Error("env/" + field + "：环境变量值不符合声明");
      }
    }
    apply("explicit", explicit);
    complete(values, "settings", sources);
    return { values, sources };
  }

  return { id, fileSchema, checkLayer, fileLayer, parseValue, resolve };
}
