import { Ajv, type AnySchema, type ErrorObject } from "ajv";
import { jsonPointer } from "../dsl/expansion.ts";
import { child, isStringArray, object, type Json } from "../../src/model.ts";

export interface Contract {
  schema?: AnySchema;
  resultSchema?: AnySchema;
}

export function schema(value: unknown, location: string): Contract["schema"] {
  if (value === undefined || typeof value === "boolean" || object(value)) return value;
  throw new Error(location + "：Schema 必须是对象或布尔值");
}

// 仅为定位槽位读取本地指针，不改写 Schema。约束的编译和判定始终交给 Ajv。
function referenced(root: AnySchema, field: unknown): unknown {
  const seen = new Set<string>();
  while (object(field) && typeof field.$ref === "string" && field.$ref.startsWith("#/")) {
    if (seen.has(field.$ref)) return;
    seen.add(field.$ref);
    field = jsonPointer(root, field.$ref, "Schema").value;
  }
  return field;
}

function fieldAt(root: AnySchema, value: unknown, path: string[]) {
  let field = referenced(root, value);
  for (const key of path) {
    if (!object(field)) return;
    if (object(field.properties) && Object.hasOwn(field.properties, key)) field = field.properties[key];
    else if (/^\d+$/.test(key)) field = Array.isArray(field.items) ? field.items[Number(key)] : field.items;
    else return;
    field = referenced(root, field);
  }
  return field;
}

// 已有槽位可以直接限制单键调用的目标名。这类契约检查的是表达式，不是被调动作的产出。
// 仅限字段本身的显式约束；普通 object 和 anyOf 中的值分支仍须检查实际结果。
export function checksExpression(schema: Contract["schema"], path: string[]) {
  if (schema === undefined) return false;
  const field = fieldAt(schema, schema, path);
  if (field === false) return true; // 此位置禁止出现任何值，不能推迟到取用后。
  if (!object(field)) return false;
  const propertyNames = referenced(schema, field.propertyNames);
  if (!object(propertyNames)) return false;
  const { enum: names, pattern } = propertyNames;
  return (isStringArray(names) && names.every(name => name.startsWith("$")))
    || (typeof pattern === "string" && pattern.startsWith("^\\$"));
}

// 只延迟依赖未知值的联合或条件分支。按实例和契约路径共同限定，不能吞掉
// 同一对象的独立约束，也不能让数组中另一个尚未取用的槽位阻止本项验收。
function pendingBranches(root: AnySchema, errors: ErrorObject[], pending: ReadonlySet<string>) {
  const branches: { at: string; prefix: string }[] = [];
  for (const { keyword, schemaPath, instancePath, params } of errors) {
    if (!["oneOf", "anyOf", "if"].includes(keyword) || !schemaPath.startsWith("#/")) continue;
    const rule = jsonPointer(root, schemaPath, "Schema").value;
    const choices = Array.isArray(rule) ? rule : [rule];
    for (const path of pending) {
      if (!path.startsWith(instancePath + "/")) continue;
      const keys = path.slice(instancePath.length + 1).split("/").map(s => s.replaceAll("~1", "/").replaceAll("~0", "~"));
      if (!choices.some(choice => fieldAt(root, choice, keys) !== undefined)) continue;
      const prefix = keyword === "if" ? schemaPath.slice(0, -2) + params.failingKeyword : schemaPath;
      branches.push({ at: instancePath, prefix });
      break;
    }
  }
  return branches;
}

// 待取用的槽位可能是第一个错误，仍要检查整份输入中的其他字段。
const ajv = new Ajv({ ownProperties: true, addUsedSchema: false, allErrors: true });

export function validator(value: Contract["schema"], location: string) {
  if (value === undefined) return;
  let check;
  try {
    check = ajv.compile(value);
  } catch (cause) {
    throw new Error(location + "：Schema 编译失败，" + (cause instanceof Error ? cause.message : "无效声明"), { cause });
  }
  if ("$async" in check) throw new Error(location + "：只接受同步 Schema");
  return check;
}

// 安装时先确认声明可用；占位和实参仍由预检与实际调用分别校验。
export function checkSchemas(binding: Contract & { callbacks?: Record<string, Contract> }, at: string) {
  function check(contract: Contract, location: string) {
    validator(contract.schema, location + ".schema");
    validator(contract.resultSchema, location + ".resultSchema");
  }
  check(binding, at);
  for (const [slot, contract] of Object.entries(binding.callbacks ?? {})) {
    check(contract, at + ".callbacks " + slot);
  }
}

export function validate(
  binding: Contract, field: keyof Contract, value: Json, location: string | ((path: string) => string),
  pending?: ReadonlySet<string>,
): void {
  const at = typeof location === "string" ? (path: string) => location + path : location;
  const root = binding[field];
  if (root === undefined) return;
  const check = validator(root, at(""));
  if (!check || check(value)) return;
  if (!check.errors?.length) throw new Error(at("") + "：" + field + " 校验失败");
  const branches = pending?.size ? pendingBranches(root, check.errors, pending) : [];
  for (const error of check.errors) {
    const path = error.instancePath;
    // 只有表达式本身及其内部是未知值。父对象的 required、额外属性等不能一并跳过。
    if (pending?.size) {
      let current = path;
      while (current && !pending.has(current)) current = current.slice(0, current.lastIndexOf("/"));
      if (current) continue;
      // if 只是 then / else 错误的汇总，实际错误已在对应分支中报告。
      if (error.keyword === "if" || branches.some(({ at, prefix }) =>
        (path === at || path.startsWith(at + "/"))
        && (error.schemaPath === prefix || error.schemaPath.startsWith(prefix + "/")))) continue;
    }
    const extra = error.keyword === "additionalProperties" ? error.params.additionalProperty : undefined;
    const origin = at(typeof extra === "string" ? child(path, extra) : path);
    throw new Error(origin + "：" + field + " 校验失败，" + error.message);
  }
}
