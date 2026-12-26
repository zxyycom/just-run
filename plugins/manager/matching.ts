import { child, plainObject } from "@just-run/contracts";

type Scalar = string | number | boolean | null;
type Rule = Scalar | { max: number };
type Status = "match" | "miss" | "unknown";

// 同一提供方可能绑定到多个别名，只复制发生合并的对象，不改写任一层。
export function mergeCapabilities(provider: unknown, override: unknown): unknown {
  if (override === undefined) return provider;
  if (!plainObject(provider) || !plainObject(override)) return override;
  const changes = Object.entries(override).map(([key, value]) => [
    key, Object.hasOwn(provider, key) ? mergeCapabilities(provider[key], value) : value,
  ]);
  return { ...provider, ...Object.fromEntries(changes) };
}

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

// 每次查询只整理一次条件，再对范围内的各个公开入口分别判断。
export function capabilityMatcher(match: unknown = {}, status: unknown = "match") {
  if (status !== "match" && status !== "unknown" && status !== "all") {
    throw new Error("/status：需要 match、unknown 或 all");
  }
  const required = conditions(match);
  return (declaration: unknown, path: string) => {
    const named = entries(declaration === undefined ? {} : declaration, path);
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
    if (status === "all" || status === result) return { status: result, groups };
  };
}
