import { Ajv, type AnySchema, type ErrorObject, type ValidateFunction } from "ajv";
import { jsonPointer } from "../dsl/expansion.ts";
import { child, isStringArray, object, type Contract, type Json, type Schema } from "../../packages/runtime/core/model.ts";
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
type Scope = { pending: Map<string, string[][]>; branches: Map<string, Set<ErrorObject>> };

// 只在路径段边界取前缀：/1 不能匹配 /10，分支 1 也不能匹配分支 10。
function* parents(path: string) {
  for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) yield path.slice(0, i);
}

function conditional({ keyword, schemaPath }: ErrorObject) {
  return (keyword === "oneOf" || keyword === "anyOf" || keyword === "if") && schemaPath.startsWith("#/");
}

// Ajv 把直接引用的错误记在目标规则下。沿规则内真正进入子值的步骤回退，
// 区分当前实例引用产生的字段错误和子实例独立引用同一规则产生的错误。
function appliesAt(ref: string, { schemaPath, instancePath }: ErrorObject, at: string) {
  const end = schemaPath.lastIndexOf("/");
  if (end === ref.length) return instancePath === at;
  const steps = schemaPath.slice(ref.length + 1, end).split("/");
  for (let i = 0; i < steps.length; i++) {
    const key = steps[i];
    // 表项名也可能叫 items；dependencies 的子规则仍作用于原对象。
    const property = key === "properties" || key === "patternProperties";
    if (property || key === "dependencies") i++;
    if (property || key === "additionalProperties"
      || key === "items" || key === "additionalItems" || key === "contains") {
      if (instancePath === at) return false;
      instancePath = instancePath.slice(0, instancePath.lastIndexOf("/"));
    }
  }
  return instancePath === at;
}

// fieldAt 的第一步只能走同名属性或数字下标。含 items 时仍逐条核对相对路径。
function dependsOnPending(root: AnySchema, choice: Json, pending: Scope["pending"]) {
  const field = referenced(root, choice);
  if (!object(field)) return false;
  const matches = (parts: string[]) => fieldAt(root, field, parts) !== undefined;
  if (field.items !== undefined) {
    for (const paths of pending.values()) if (paths.some(matches)) return true;
    return false;
  }
  return object(field.properties) && Object.keys(field.properties).some(key => pending.get(key)?.some(matches));
}

function firstKnownError(root: AnySchema, errors: ErrorObject[], pending: Pending) {
  // 只为出现联合或条件汇总的实例收集其下的待取值和分支错误。
  const scopes = new Map<string, Scope>();
  for (const error of errors) {
    if (conditional(error) && !scopes.has(error.instancePath)) {
      scopes.set(error.instancePath, { pending: new Map(), branches: new Map() });
    }
  }
  if (scopes.size) {
    for (const [path, parts] of pending) {
      // 只在入表时截取相对路径，不让每个候选分支都拆一次实例路径。
      let depth = 0;
      for (const at of parents(path)) {
        const group = scopes.get(at)?.pending;
        if (group) {
          const relative = parts.slice(depth);
          const paths = group.get(relative[0]);
          if (paths) paths.push(relative);
          else group.set(relative[0], [relative]);
        }
        depth++;
      }
    }
  }
  // 按 Ajv 的顺序保留已知错误，并记录它所在的各级分支，撤回时不用重新查找。
  const known = new Map<ErrorObject, Set<ErrorObject>[]>();
  function index(at: string, error: ErrorObject, memberships: Set<ErrorObject>[]) {
    const scope = scopes.get(at);
    if (!scope?.pending.size) return;
    for (const prefix of parents(error.schemaPath)) {
      let branch = scope.branches.get(prefix);
      if (!branch) {
        branch = new Set();
        scope.branches.set(prefix, branch);
      }
      branch.add(error);
      memberships.push(branch);
    }
  }

  // 同一数组的各项可能报告同一个 Schema 指针；只复用规则，不共享实例错误。
  const rules = new Map<string, Json>();
  function rule(path: string) {
    const prior = rules.get(path);
    if (prior !== undefined) return prior;
    const { value } = jsonPointer(root, path, "Schema");
    rules.set(path, value);
    return value;
  }

  function defer({ keyword, schemaPath, instancePath, params }: ErrorObject, scope: Scope) {
    const value = rule(schemaPath);
    const choices = Array.isArray(value) ? value : [value];
    if (!choices.some(choice => dependsOnPending(root, choice, scope.pending))) return false;

    // 直接引用的分支报告目标路径。每个引用只撤回一份相同错误，不能吞掉
    // 同一实例在其他位置（例如 allOf）独立引用同一契约产生的错误。
    const withdrawn = new Set<ErrorObject>();
    const references = new Map<string, Map<string, ErrorObject[]>>();
    const identity = (error: ErrorObject) => JSON.stringify([error.instancePath, error.schemaPath, error.params]);
    const collect = (prefix: string, choice: Json) => {
      const matches = new Map<string, ErrorObject>();
      for (const error of scope.branches.get(prefix) ?? []) {
        if (!withdrawn.has(error)) matches.set(identity(error), error);
      }
      const ref = object(choice) && choice.$ref;
      if (typeof ref === "string" && ref.startsWith("#/")) {
        // 同一联合内重复引用时按错误分组，从末尾逐份取，不为每个引用重扫整组。
        let groups = references.get(ref);
        if (!groups) {
          groups = Map.groupBy(scope.branches.get(ref) ?? [], identity);
          references.set(ref, groups);
        }
        for (const [id, group] of groups) {
          let error = group.pop();
          while (error && withdrawn.has(error)) error = group.pop();
          if (!group.length) groups.delete(id);
          if (error && appliesAt(ref, error, instancePath)) matches.set(id, error);
        }
      }
      for (const error of matches.values()) withdrawn.add(error);
      return matches.size;
    };
    if (keyword === "if") {
      const prefix = schemaPath.slice(0, -2) + params.failingKeyword;
      collect(prefix, rule(prefix));
    } else {
      // 每个候选都已因确定值而失败时，再取用任何槽位也不能让联合成立。
      let allFailed = true;
      for (const [i, choice] of choices.entries()) {
        if (!collect(schemaPath + "/" + i, choice)) allFailed = false;
      }
      if (allFailed) return false;
    }
    for (const error of withdrawn) {
      for (const branch of known.get(error)!) branch.delete(error);
      known.delete(error);
    }
    return true;
  }

  // Ajv 先报告分支错误，再报告汇总。已推迟的汇总无需入表；if 本身只汇总 then / else。
  for (const error of errors) {
    let path = error.instancePath;
    while (path && !pending.has(path)) path = path.slice(0, path.lastIndexOf("/"));
    if (path) continue;
    const scope = scopes.get(error.instancePath);
    if (scope?.pending.size && conditional(error) && defer(error, scope)) continue;
    if (error.keyword === "if") continue;
    if (!scopes.size) return error;
    const memberships: Set<ErrorObject>[] = [];
    known.set(error, memberships);
    index(error.instancePath, error, memberships);
    for (const parent of parents(error.instancePath)) index(parent, error, memberships);
  }
  return known.keys().next().value;
}

// 待取用的槽位可能是第一个错误，仍要检查整份输入中的其他字段。
const options = { ownProperties: true, addUsedSchema: false, allErrors: true };
// 只共享内置元模式和两个布尔契约。Ajv 的编译器会强引用业务 Schema 及其引用表，
// 因此每份根契约单独编译，按对象而不是 $id 复用；外部不再持有契约时可一并回收。
const meta = new Ajv(options);
const validators = new WeakMap<object, ValidateFunction>();

export function validator(value: Contract["schema"], location: string, { warnings = true } = {}) {
  if (value === undefined) return;
  if (typeof value === "boolean") return meta.compile(value);
  const prior = validators.get(value);
  if (prior) return prior;
  let check;
  try {
    meta.validateSchema(value, true);
    check = new Ajv({ ...options, validateSchema: false, logger: warnings ? undefined : false }).compile(value);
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
