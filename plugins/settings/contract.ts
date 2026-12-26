import { isDeepStrictEqual } from "node:util";
import { asJson, digest } from "@just-run/contracts/json";
import { child, isStringArray, object, pointerParts, text, type Json } from "@just-run/contracts";
import { isDeviceName } from "@just-run/paths";
import { allowsObject, settingsSchema } from "./schema.ts";

const trusted = ["global", "user"] as const;
export const scopes = Object.freeze([...trusted, "directory"] as const);
const allSources = [...scopes, "env", "explicit"];
export type Scope = typeof scopes[number];
export type Values = Record<string, Json>;
type Origins = Record<string, string>;
type Layer = { source: string; values: Values };

// 标识直接构成文件路径，作用域之外不能再分层。
function settingsId(raw: unknown) {
  const id = text(raw, "settings.id");
  if (id.length > 214 || !/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/.test(id)
    || id.split("/").some(part => part.endsWith(".") || isDeviceName(part))) {
    throw Error("settings.id：需要包名或 @作用域/包名，不能包含路径或版本");
  }
  return id;
}

export function layerSource(scope: Scope, shared: boolean) {
  return shared ? "shared:" + scope : scope;
}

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
function overlay(values: Values, incoming: Values, sources: Origins, source: string, path = "", selected?: ReadonlySet<string>) {
  for (const [key, value] of Object.entries(incoming)) {
    if (selected && !selected.has(key)) continue;
    const pointer = child(path, key);
    const prior = Object.hasOwn(values, key) ? values[key] : undefined;
    sources[path ? pointer : key] = source;
    let next = value;
    if (object(value)) {
      const nested = object(prior) ? prior : {};
      overlay(nested, value, sources, source, pointer);
      next = nested;
    } else {
      if (object(prior)) forget(prior, sources, pointer);
      if (Array.isArray(value)) next = structuredClone(value);
    }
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
  if (Object.keys(settings).some(key => !["id", "fields", "schema", "env", "sources", "secrets", "shared"].includes(key))) {
    throw new Error("settings：未知声明项");
  }
  const id = settingsId(settings.id);
  const { layer, secrets, shared, projected, check, complete, coupled, required } = settingsSchema(settings);
  const { properties } = layer;
  const fields = Object.entries(properties);
  const { allowed, variables } = policies(settings, properties, secrets);
  const defaults: Values = {};
  const nonObjects = new Set<string>();
  for (const [name, rule] of fields) {
    if (object(rule) && rule.default !== undefined) defaults[name] = rule.default;
    if (object(rule) && !allowsObject(rule)) nonObjects.add(name);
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

  function fileSchema(scope: Scope): typeof layer {
    checkScope(scope);
    return structuredClone({ ...layer, properties: Object.fromEntries(fields.filter(([name]) => allowed(name, scope))) });
  }

  function hasFields(scope: Scope, sharedOnly = false) {
    checkScope(scope);
    return fields.some(([name]) => (!sharedOnly || shared.has(name)) && allowed(name, scope));
  }

  function requiresAbsoluteRoot(scope: Scope, sharedOnly: boolean) {
    return fields.some(([name]) => (!sharedOnly || shared.has(name)) && allowed(name, scope) && !allowed(name, "directory"));
  }

  function checkLayer(scope: Scope, input: unknown) {
    checkScope(scope);
    validate(scope, record(input, scope));
  }

  function update(scope: Scope, values: Values, field: string, text: string, at: string, expression?: Json) {
    const value = expression ?? decode(field, text);
    if (!allowed(field, scope)) throw new Error(child(at, field) + "：不允许从此来源设置");
    return record({ ...values, [field]: value }, at);
  }

  function defaultValues(input: unknown) {
    const values = record(input, "default");
    check(values, "default");
    return values;
  }

  function prepare(layers: Partial<Record<Scope, Values>>, env: Record<string, string | undefined> = {}, explicit: Values = {},
    sharedLayers: Partial<Record<Scope, Values>> = {}) {
    for (const scope of [...Object.keys(layers), ...Object.keys(sharedLayers)]) checkScope(scope);
    const stack: Layer[] = [{ source: "default", values: defaults }];
    for (const scope of scopes) {
      const source = layerSource(scope, true);
      let values: Values = {};
      if (Object.hasOwn(sharedLayers, scope) && sharedLayers[scope] !== undefined) {
        const input = record(sharedLayers[scope], source);
        const filtered = Object.fromEntries(Object.entries(input).filter(([name]) => shared.has(name) && allowed(name, scope)));
        values = validate(scope, filtered, source);
      }
      stack.push({ source, values });
    }
    for (const scope of scopes) {
      const values = Object.hasOwn(layers, scope) && layers[scope] !== undefined ? validate(scope, record(layers[scope], scope)) : {};
      stack.push({ source: scope, values });
    }
    const environment: Values = {};
    for (const [field, variable] of variables) {
      if (!Object.hasOwn(env, variable)) continue;
      const text = env[variable];
      if (text === undefined) continue;
      try {
        environment[field] = parseValue(field, text);
      } catch {
        throw new Error("env/" + field + "：环境变量值不符合声明");
      }
    }
    stack.push({ source: "env", values: environment }, { source: "explicit", values: validate("explicit", record(explicit, "explicit")) });
    return stack;
  }

  function checkRequired(stack: readonly Layer[], selected: ReadonlySet<string> | undefined, pending: ReadonlySet<string>) {
    for (const name of required) {
      if (!coupled && selected && !selected.has(name)) continue;
      if (pending.has(name) || stack.some(layer => Object.hasOwn(layer.values, name))) continue;
      const at = Object.hasOwn(properties, name) ? child("settings", name) : "settings";
      throw new Error(at + "：设置校验失败（required）");
    }
  }

  function finish(stack: readonly Layer[], selected?: ReadonlySet<string>, incomplete = false) {
    const values: Values = {};
    const sources: Origins = {};
    const independent = coupled ? undefined : selected;
    for (const layer of stack) overlay(values, layer.values, sources, layer.source, "", independent);
    if (!incomplete) complete(values, "settings", sources, independent);
    return selected && coupled ? {
      values: Object.fromEntries(Object.entries(values).filter(([name]) => selected.has(name))),
      sources: Object.fromEntries(Object.entries(sources).filter(([name]) => selected.has(name.startsWith("/") ? pointerParts(name)[0] : name))),
    } : { values, sources };
  }

  function resolve(...args: Parameters<typeof prepare>) {
    return finish(prepare(...args));
  }

  return { id, fields: fields.map(([name]) => name), coupled,
    isSecret: (name: string) => secrets.has(name),
    permits: (name: string, scope: Scope) => allowed(name, scope) === true,
    excludesObject: (name: string) => nonObjects.has(name),
    validate,
    isShared: (name: string) => shared.has(name), fileSchema, hasFields, requiresAbsoluteRoot,
    checkScope, checkLayer, update, defaultValues, parseValue, prepare, checkRequired, finish, resolve,
    // 内部合成声明所需的完整字段投影和权限。
    sharedFields: projected,
    sharedSources: (field: string) => allSources.filter(source => allowed(field, source)) };
}

// 插件默认值和说明不是共用契约；字段内部的默认值也不应成为全局提示或默认。
function withoutAnnotations(value: Json, comparison: boolean): Json {
  if (!object(value)) return value;
  const result: Values = {};
  const maps = ["properties", "patternProperties", "$defs", "definitions", "dependencies"];
  const branches = ["items", "additionalItems", "additionalProperties", "propertyNames", "contains",
    "if", "then", "else", "not", "allOf", "anyOf", "oneOf"];
  for (const [key, item] of Object.entries(value)) {
    if (key === "default" || comparison && ["title", "description", "examples", "$comment"].includes(key)) continue;
    if (comparison && key === "enum" && Array.isArray(item)) {
      // JSON 对象成员顺序和枚举成员顺序都不影响取值约束。
      result[key] = item.map(digest).sort();
    } else if (comparison && ["required", "type"].includes(key) && isStringArray(item)) {
      result[key] = [...item].sort();
    } else if (maps.includes(key) && object(item)) {
      result[key] = Object.fromEntries(Object.entries(item).map(([name, rule]) =>
        [name, comparison && key === "dependencies" && isStringArray(rule) ? [...rule].sort() : withoutAnnotations(rule, comparison)]));
    } else if (branches.includes(key)) {
      result[key] = Array.isArray(item) ? item.map(rule => withoutAnnotations(rule, comparison)) : withoutAnnotations(item, comparison);
    } else result[key] = item;
  }
  return result;
}

export function sharedDeclaration(declarations: readonly unknown[]): Values {
  const properties: Values = {};
  const sources: Values = {};
  const comparable = new Map<string, Json>();
  for (const declaration of declarations) {
    const contract = compileSettings(declaration);
    for (const [name, field] of Object.entries(contract.sharedFields())) {
      const rule = withoutAnnotations(field, true);
      const permissions = contract.sharedSources(name);
      if (comparable.has(name)) {
        if (!isDeepStrictEqual(comparable.get(name), rule)
          || !isDeepStrictEqual(sources[name], permissions)) {
          throw new Error("settings.shared/" + name + "：共用字段约束或来源不兼容");
        }
      } else {
        comparable.set(name, rule);
        properties[name] = withoutAnnotations(field, false);
        sources[name] = permissions;
      }
    }
  }
  return { id: "jr-shared", schema: { type: "object", properties, additionalProperties: false }, sources, shared: Object.keys(properties) };
}
