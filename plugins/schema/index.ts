import { Ajv, type AnySchema, type ErrorObject, type ValidateFunction } from "ajv";
import { jsonPointer } from "../dsl/expansion.ts";
import { child, isStringArray, object, type Contract, type Json, type Schema } from "../../src/model.ts";
export type { Contract };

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

function fieldAt(root: AnySchema, value: unknown, path: readonly string[]) {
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
export function checksExpression(schema: Schema, path: readonly string[]) {
  const field = fieldAt(schema, schema, path);
  if (field === false) return true; // 此位置禁止出现任何值，不能推迟到取用后。
  if (!object(field)) return false;
  const propertyNames = referenced(schema, field.propertyNames);
  if (!object(propertyNames)) return false;
  const { const: name, enum: names, pattern } = propertyNames;
  return (typeof name === "string" && name.startsWith("$"))
    || (isStringArray(names) && names.every(name => name.startsWith("$")))
    || (typeof pattern === "string" && pattern.startsWith("^\\$"));
}

type Pending = ReadonlyMap<string, readonly string[]>;

function firstKnownError(root: AnySchema, errors: ErrorObject[], pending: Pending) {
  // Ajv 先报告分支错误，再报告汇总。只撤回依赖待取值的分支，保留独立约束。
  const known = new Set<ErrorObject>();
  for (const summary of errors) {
    const { keyword, schemaPath, instancePath: at, params } = summary;
    let path = at;
    while (path && !pending.has(path)) path = path.slice(0, path.lastIndexOf("/"));
    if (path) continue;
    // if 只汇总 then / else 的错误，即使条件已知，分支内部也可能仍有待取值。
    if (keyword !== "if") known.add(summary);
    if (!["oneOf", "anyOf", "if"].includes(keyword) || !schemaPath.startsWith("#/")) continue;
    const rule = jsonPointer(root, schemaPath, "Schema").value;
    const choices = Array.isArray(rule) ? rule : [rule];
    const depth = at.split("/").length - 1;
    const depends = choices.some(choice => {
      for (const [path, parts] of pending) {
        if (path.startsWith(at + "/") && fieldAt(root, choice, parts.slice(depth)) !== undefined) return true;
      }
      return false;
    });
    if (!depends) continue;

    // 直接引用的分支报告目标路径。每个引用只撤回一份相同错误，不能吞掉
    // 同一实例在其他位置（例如 allOf）独立引用同一契约产生的错误。
    function branchErrors(prefix: string, choice: Json) {
      const ref = object(choice) && typeof choice.$ref === "string" && choice.$ref.startsWith("#/") ? choice.$ref : undefined;
      const matches = new Map<string, ErrorObject>();
      for (const error of known) {
        if (error.instancePath !== at && !error.instancePath.startsWith(at + "/")) continue;
        if (error.schemaPath.startsWith(prefix + "/") || (ref && error.schemaPath.startsWith(ref + "/"))) {
          matches.set(JSON.stringify([error.instancePath, error.schemaPath, error.params]), error);
        }
      }
      return [...matches.values()];
    }
    if (keyword === "if") {
      const prefix = schemaPath.slice(0, -2) + params.failingKeyword;
      for (const error of branchErrors(prefix, jsonPointer(root, prefix, "Schema").value)) known.delete(error);
    } else {
      // 每个候选都已因确定值而失败时，再取用任何槽位也不能让联合成立。
      const branches = choices.map((choice, i) => branchErrors(schemaPath + "/" + i, choice));
      if (branches.every(branch => branch.length)) continue;
      known.delete(summary);
      for (const branch of branches) for (const error of branch) known.delete(error);
    }
  }
  return known.values().next().value;
}

// 待取用的槽位可能是第一个错误，仍要检查整份输入中的其他字段。
const options = { ownProperties: true, addUsedSchema: false, allErrors: true };
// 只共享内置元模式和两个布尔契约。Ajv 的编译器会强引用业务 Schema 及其引用表，
// 因此每份根契约单独编译，按对象而不是 $id 复用；外部不再持有契约时可一并回收。
const meta = new Ajv(options);
const validators = new WeakMap<object, ValidateFunction>();

export function validator(value: Contract["schema"], location: string) {
  if (value === undefined) return;
  if (typeof value === "boolean") return meta.compile(value);
  const prior = validators.get(value);
  if (prior) return prior;
  let check;
  try {
    meta.validateSchema(value, true);
    check = new Ajv({ ...options, validateSchema: false }).compile(value);
  } catch (cause) {
    throw new Error(location + "：Schema 编译失败，" + (cause instanceof Error ? cause.message : "无效声明"), { cause });
  }
  if ("$async" in check) throw new Error(location + "：只接受同步 Schema");
  validators.set(value, check);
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
  pending?: Pending,
): void {
  const at = typeof location === "string" ? (path: string) => location + path : location;
  const root = binding[field];
  if (root === undefined) return;
  const check = validator(root, at(""));
  if (!check || check(value)) return;
  if (!check.errors?.length) throw new Error(at("") + "：" + field + " 校验失败");
  const error = pending?.size ? firstKnownError(root, check.errors, pending) : check.errors[0];
  if (!error) return;
  const path = error.instancePath;
  const extra = error.keyword === "additionalProperties" ? error.params.additionalProperty : undefined;
  const origin = at(typeof extra === "string" ? child(path, extra) : path);
  throw new Error(origin + "：" + field + " 校验失败，" + error.message);
}
