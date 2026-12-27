import { child, jsonPointer, isStringArray, object, pointerParts, type Json } from "@just-run/contracts/values";
import { validator } from "@just-run/schema";

type Fields = Record<string, Json>;

const reference = {
  type: "object", required: ["from"], additionalProperties: false,
  properties: { from: { type: "string", minLength: 1, pattern: "\\S" } },
};

function expand(fields: Fields, secrets: Set<string>, shared: Set<string>): Fields {
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => {
    if (object(field)) {
      if (field.shared !== undefined && typeof field.shared !== "boolean") {
        throw new Error("settings.fields：shared 须为布尔值");
      }
      if (field.shared === true) shared.add(name);
      const { shared: _shared, ...rule } = field;
      field = rule;
      if (field.secret === undefined) return [name, field];
      if (field.secret !== true || Object.keys(field).some(key => key !== "secret" && key !== "description")) {
        throw new Error("settings.fields：凭据只声明 secret: true 和可选说明");
      }
      secrets.add(name);
      const { secret, ...annotations } = field;
      return [name, { ...reference, ...annotations }];
    }
    if (Array.isArray(field)) throw new Error("settings.fields：数组字段需要声明 Schema");
    return [name, { type: field === null ? "null" : typeof field, default: field }];
  }));
}

const kinds = ["object", "array", "number", "boolean", "string", "null"] as const;
type Kind = typeof kinds[number];

function kind(value: Json) {
  return value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
}

function declaredKinds(rule: Fields) {
  let possible: readonly Kind[] = kinds;
  if (rule.type !== undefined) {
    const types = Array.isArray(rule.type) ? rule.type : [rule.type];
    possible = possible.filter(type => types.includes(type) || type === "number" && types.includes("integer"));
  }
  if (rule.const !== undefined) {
    const type = kind(rule.const);
    possible = possible.filter(item => item === type);
  }
  if (Array.isArray(rule.enum)) {
    const types = new Set<string>();
    for (const value of rule.enum) types.add(kind(value));
    possible = possible.filter(type => types.has(type));
  }
  return possible;
}

// 只推断文本解析和内联消歧需要的 JSON 种类。引用已经展开，条件和具体值仍交给完整校验。
function fieldKinds(rule: Json): readonly Kind[] {
  if (!object(rule)) return rule === false ? [] : kinds;
  let possible = declaredKinds(rule);
  if (Array.isArray(rule.allOf)) for (const branch of rule.allOf) {
    const types = fieldKinds(branch);
    possible = possible.filter(type => types.includes(type));
  }
  for (const choices of [rule.anyOf, rule.oneOf]) {
    if (!Array.isArray(choices)) continue;
    const types = new Set<Kind>();
    for (const branch of choices) for (const type of fieldKinds(branch)) types.add(type);
    possible = possible.filter(type => types.has(type));
  }
  return possible;
}

// 对象补齐后条件可能反转；非对象则不能靠别层补齐，仍按原条件判断。
function relaxObject(rule: Fields, original: Fields, full: (branch: Json) => Json) {
  const scalar: Fields = {};
  for (const key of ["if", "then", "else", "not", "const", "enum"]) {
    if (rule[key] === undefined) continue;
    scalar[key] = rule[key];
    delete rule[key];
  }
  const all = Array.isArray(rule.allOf) ? rule.allOf : [];
  if (Object.keys(scalar).length && rule.type !== "object") all.push({ anyOf: [{ type: "object" }, scalar] });
  // 只有部分对象可能靠补齐字段消除歧义。非对象用原分支，避免嵌套 oneOf 反复复制放宽后的投影。
  if (Array.isArray(original.oneOf) && Array.isArray(rule.oneOf)
    && rule.oneOf.filter(branch => fieldKinds(branch).includes("object")).length > 1) {
    const partial = { anyOf: rule.oneOf };
    all.push(rule.type === "object" ? partial : {
      if: { type: "object" }, then: partial, else: { oneOf: original.oneOf.map(full) },
    });
    delete rule.oneOf;
  }
  if (all.length) rule.allOf = all;
}

function localReference(root: Fields, ref: Json) {
  try {
    return jsonPointer(root, ref, "settings.schema").value;
  } catch {
    throw new Error("settings.schema：本地 $ref 无效");
  }
}

// 只展开文件实际可用的字段，不把未授权字段或整份定义表带进编辑器副本。
function fileProperties(root: Fields, properties: Fields, secrets: Set<string>, partial = true) {
  let remaining = 100_000;
  function project(rule: Json, partial: boolean, depth: number, secret?: string): Json {
    if (!object(rule)) return rule;
    if (--remaining < 0 || depth > 100) throw new Error("settings.schema：不支持递归或过大的引用展开");
    if (secret && (rule.default !== undefined || rule.examples !== undefined)) {
      throw new Error("settings/" + secret + "：不能为凭据声明默认值或示例");
    }
    if (rule.$ref !== undefined) {
      if (typeof rule.$ref !== "string" || !/^#\/(?:\$defs|definitions)\//.test(rule.$ref)
        || Object.keys(rule).some(key => !["$ref", "description", "title", "default", "examples"].includes(key))) {
        throw new Error("settings.schema：字段只支持指向本地定义的独立 $ref");
      }
      const { $ref, ...annotations } = rule;
      const target = project(localReference(root, $ref), partial, depth + 1, secret);
      return object(target) ? { ...target, ...annotations } : target;
    }

    // 组合分支仍在检查同一个值。只放宽可合并对象的完整性，数组子项和凭据引用必须一次给全。
    const mergeable = partial && declaredKinds(rule).includes("object");
    const result = { ...rule };
    delete result.$defs;
    delete result.definitions;
    if (mergeable) {
      for (const key of ["required", "minProperties", "dependencies"]) delete result[key];
    }
    const nested = (item: Json, partial: boolean) => project(item, partial, depth + 1, secret);
    for (const [key, value] of Object.entries(result)) {
      if (["properties", "patternProperties", "dependencies"].includes(key) && object(value)) {
        result[key] = Object.fromEntries(Object.entries(value).map(([name, field]) =>
          [name, nested(field, mergeable)]));
      } else if (["additionalProperties", "propertyNames", "items", "contains", "additionalItems",
        "not", "if", "then", "else", "oneOf", "anyOf", "allOf"].includes(key)) {
        result[key] = Array.isArray(value) ? value.map(item => nested(item, key !== "items" && mergeable))
          : nested(value, key === "additionalProperties" && mergeable);
      }
    }
    if (mergeable) relaxObject(result, rule, branch => nested(branch, false));
    return result;
  }

  // 根对象分支不进入文件投影，但随原声明交付。只沿仍描述同一对象的 Schema 边查找凭据。
  const roots = new Set<Json>();
  if (secrets.size) roots.add(root);
  const containsSecret = (value: Json) => object(value) && Object.keys(value).some(name => secrets.has(name));
  for (const rule of roots) {
    if (!object(rule)) continue;
    if (containsSecret(rule.default) || Array.isArray(rule.examples) && rule.examples.some(containsSecret)) {
      throw new Error("settings.schema：顶层默认值或示例不能包含凭据字段");
    }
    if (rule !== root) {
      const named = object(rule.properties) ? rule.properties : {};
      const patterns = object(rule.patternProperties) ? Object.entries(rule.patternProperties).map(([pattern, field]) => {
        try {
          return { match: new RegExp(pattern, "u"), field };
        } catch {
          throw new Error("settings.schema：字段名模式无效");
        }
      }) : [];
      for (const name of secrets) {
        let covered = Object.hasOwn(named, name);
        if (covered) project(named[name], false, 0, name);
        for (const { match, field } of patterns) {
          if (match.test(name)) {
            project(field, false, 0, name);
            covered = true;
          }
        }
        if (!covered && rule.additionalProperties !== undefined) project(rule.additionalProperties, false, 0, name);
      }
    }
    if (rule.$ref !== undefined) roots.add(localReference(root, rule.$ref));
    for (const key of ["if", "then", "else", "not"]) {
      if (rule[key] !== undefined) roots.add(rule[key]);
    }
    for (const key of ["allOf", "anyOf", "oneOf"]) {
      const branches = rule[key];
      if (Array.isArray(branches)) for (const branch of branches) roots.add(branch);
    }
    if (object(rule.dependencies)) for (const branch of Object.values(rule.dependencies)) roots.add(branch);
  }

  const fields: Fields = {};
  for (const [name, field] of Object.entries(properties)) {
    if (!name.trim() || name.startsWith("/") || name === "__proto__" || /[\x00-\x1f]/.test(name)) {
      throw new Error("settings：无效的字段名");
    }
    const secret = secrets.has(name);
    fields[name] = project(field, partial && !secret, 0, secret ? name : undefined);
  }
  return fields;
}

// 只跟随仍然无条件约束根对象的分支，不进入子字段或猜测条件、联合的选择。
function requiredFields(root: Fields) {
  const required = new Set<string>();
  const rules = new Set<Json>([root]);
  for (const rule of rules) {
    if (!object(rule)) continue;
    if (isStringArray(rule.required)) for (const name of rule.required) required.add(name);
    if (rule.$ref !== undefined) rules.add(localReference(root, rule.$ref));
    if (Array.isArray(rule.allOf)) for (const branch of rule.allOf) rules.add(branch);
  }
  return required;
}

export function settingsSchema(settings: Fields) {
  const { fields, schema, secrets: names = [], shared: sharedNames = [] } = settings;
  if ((fields === undefined) === (schema === undefined) || !isStringArray(names) || !isStringArray(sharedNames)) {
    throw new Error("settings：须选择 fields 或 schema，secrets 和 shared 须为字段名数组");
  }
  const secrets = new Set(names);
  const shared = new Set(sharedNames);
  const root: Fields = object(fields) ? { properties: expand(fields, secrets, shared) } : object(schema) ? schema : {};
  if (!object(root.properties) || root.type !== undefined && root.type !== "object"
    || root.$ref !== undefined || root.patternProperties !== undefined || root.default !== undefined
    || root.additionalProperties !== undefined && root.additionalProperties !== false) {
    throw new Error("settings.schema：需要通过 properties 逐项声明字段的封闭对象，默认值写在字段上");
  }
  for (const name of secrets) {
    if (!Object.hasOwn(root.properties, name)) throw new Error("settings.secrets：未知字段");
  }
  for (const name of shared) {
    if (!Object.hasOwn(root.properties, name) || secrets.has(name)) {
      throw new Error("settings.shared：共用字段必须存在且不能是凭据");
    }
  }
  const full: Fields = { ...root, type: "object", additionalProperties: false };
  const properties = fileProperties(full, root.properties, secrets);
  // 简写已展开为引用；完整声明的额外约束与引用形状同时生效，不改写原 Schema 内的指针。
  for (const name of new Set(names)) properties[name] = { ...reference, allOf: [properties[name]] };
  const layer = { type: "object", properties, additionalProperties: false };
  const fieldsToProject = root.properties;
  const coupled = ["if", "then", "else", "not", "allOf", "anyOf", "oneOf", "dependencies", "minProperties", "maxProperties",
    "enum", "const"].some(key => root[key] !== undefined);
  const types = new Map(Object.entries(properties).map(([name, rule]) => [name, fieldKinds(rule)]));
  return { layer, secrets, shared, coupled, required: requiredFields(full), types,
    projected: () => fileProperties(full, Object.fromEntries([...shared].map(name => [name, fieldsToProject[name]])), new Set(), false),
    check: compile(layer), complete: compile(full, layer) };
}

function compile(schema: Fields, layer = schema) {
  let check;
  try {
    // 编译器警告也可能打印内部投影和声明路径。只返回 Settings 自己的诊断。
    check = validator(schema, "settings.schema", { warnings: false })!;
  } catch {
    // 编译器原始异常可能包含声明片段。
    throw new Error("settings.schema：Schema 无效或包含不支持的约束");
  }
  return (values: Fields, source: string, sources?: Record<string, string>, selected?: ReadonlySet<string>) => {
    if (check(values)) return;
    // 独立字段直接复用完整契约，只忽略未选顶层字段的 required 错误。
    const errors = check.errors!;
    const error = selected ? errors.find(error => error.keyword !== "required" || error.instancePath
      || selected.has(error.params.missingProperty)) : errors[0];
    if (!error) return;
    // 动态键名也可能携带用户数据，只展示声明中可确认的路径段。
    const parts = pointerParts(error.instancePath);
    if (error.keyword === "required") parts.push(error.params.missingProperty);
    let rule: Json = layer;
    let path = "";
    let origin = source;
    for (const [index, name] of parts.entries()) {
      if (!object(rule) || !object(rule.properties) || !Object.hasOwn(rule.properties, name)) break;
      rule = rule.properties[name];
      path = child(path, name);
      const key = index === 0 ? name : path;
      if (sources && Object.hasOwn(sources, key)) origin = sources[key];
    }
    const limit = typeof error.params.limit === "number" ? " " + error.params.limit : "";
    throw new Error(origin + path + "：设置校验失败（" + error.keyword + limit + "）");
  };
}
