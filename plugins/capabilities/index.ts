import { child, plainObject } from "@just-run/contracts/values";

type Scalar = string | number | boolean | null;
type Rule = Scalar | { max: number };
type Status = "match" | "miss" | "unknown";

function entries(value: unknown, path: string) {
  if (!plainObject(value)) throw new Error(path + "：需要对象");
  const fields = Object.entries(value);
  for (const [key] of fields) {
    if (!key.trim()) throw new Error(child(path, key) + "：名称不能留空");
  }
  return fields;
}

function scalar(value: unknown): value is Scalar {
  return value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value);
}

// 具名组的合并顺序、条件的追加顺序都不改变返回的依据。
function order(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function conditions(match: unknown) {
  const result: { field: string; requested: Scalar }[] = [];
  const sets = Array.isArray(match) ? match : [match];
  for (const [index, set] of sets.entries()) {
    const path = Array.isArray(match) ? child("/match", index) : "/match";
    for (const [field, requested] of entries(set, path)) {
      if (!scalar(requested)) throw new Error(child(path, field) + "：条件需要字符串、有限数字、布尔值或 null");
      result.push({ field, requested });
    }
  }
  // 同一字段可以多次出现，不以后一次覆盖前一次。
  return result.sort((a, b) => order(a.field, b.field) || order(JSON.stringify(a.requested), JSON.stringify(b.requested)));
}

function rule(value: unknown, path: string): Rule {
  if (scalar(value)) return value;
  if (!plainObject(value)) throw new Error(path + "：声明需要标量或 {max: 数字}");
  for (const key of Object.keys(value)) {
    if (key !== "max") throw new Error(child(path, key) + "：声明只支持 max");
  }
  const { max } = value;
  if (typeof max !== "number" || !Number.isFinite(max)) throw new Error(path + "/max：需要有限数字");
  return { max };
}

function compare(requested: Scalar, declared: Rule | undefined): Status {
  if (declared === undefined) return "unknown";
  if (declared !== null && typeof declared === "object") {
    return typeof requested === "number" && requested <= declared.max ? "match" : "miss";
  }
  return requested === declared ? "match" : "miss";
}

// 同一批条件只整理一次，逐个候选返回全部判断依据。
export function capabilityMatcher(match: unknown) {
  const required = conditions(match);
  return (declaration: unknown, path = "/groups") => {
    const named = declaration === undefined ? [] : entries(declaration, path);
    const groups = named.sort(([a], [b]) => order(a, b)).map(([name, group]) => {
      const at = child(path, name);
      const rules = new Map<string, Rule>();
      for (const [field, value] of entries(group, at)) rules.set(field, rule(value, child(at, field)));
      const checks = required.map(({ field, requested }) => {
        const declared = rules.get(field);
        const status = compare(requested, declared);
        return declared === undefined ? { field, requested, status } : { field, requested, declared, status };
      });
      const groupStatus: Status = checks.some(check => check.status === "miss") ? "miss"
        : checks.some(check => check.status === "unknown") ? "unknown" : "match";
      return { name, status: groupStatus, conditions: checks };
    });
    const result: Status = !required.length || groups.some(group => group.status === "match") ? "match"
      : !groups.length || groups.some(group => group.status === "unknown") ? "unknown" : "miss";
    return { status: result, groups };
  };
}

export function match(input: unknown) {
  if (!plainObject(input)) throw new Error("match：需要参数对象");
  for (const key of Object.keys(input)) {
    if (key !== "groups" && key !== "match") throw new Error(child("", key) + "：不支持的字段");
  }
  const { groups } = input;
  if (groups === undefined) throw new Error("/groups：需要具名组对象");
  return capabilityMatcher(input.match)(groups);
}
