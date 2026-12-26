import { directory, type Project, type Rule, type Value } from "./discover.ts";
import { localFile, object, type Context, type Fields } from "./input.ts";

// 只对照动作直接声明的约束。未知关键字不影响已知上限，但不能据此宣称完整覆盖。
const common = ["title", "description", "default", "examples", "type", "$schema", "$defs", "definitions"];
const rootKeys = new Set([...common, "properties", "required", "additionalProperties"]);
const fieldKeys = new Set([
  ...common, "enum", "const", "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems", "items",
]);

function interval(value: Value) {
  if (typeof value === "boolean") return { type: "boolean", min: 0, max: 0 };
  if (typeof value === "string") {
    const length = [...value].length;
    return { type: "string", min: length, max: length };
  }
  return { type: Number.isInteger(value) ? "integer" : "number", min: value, max: value };
}

function bounds({ type, min, max }: ReturnType<typeof interval>, schema: Fields) {
  const array = schema.type === "array";
  const expected = array ? "integer" : schema.type;
  const integer = type === "integer" || type === "number" && min === max && Number.isInteger(min);
  if (typeof expected === "string" && type !== expected &&
    !(expected === "integer" && integer) && !(expected === "number" && type === "integer")) {
    return array ? "数组项数须为整数" : "类型不符合 " + expected;
  }
  if (type === "boolean") return;
  const [lower, upper] = array ? ["minItems", "maxItems"]
    : type === "string" ? ["minLength", "maxLength"] : ["minimum", "maximum"];
  const low = schema[lower] ?? (array ? 0 : undefined);
  const high = schema[upper];
  if (typeof low === "number" && min < low) return "低于 " + lower + ": " + low;
  if (typeof high === "number" && max > high) return "超过 " + upper + ": " + high;
}

function conflict(value: Value, schema: Fields) {
  const reason = bounds(interval(value), schema);
  if (reason || schema.type === "array") return reason; // 数量不是数组本身。
  if (Object.hasOwn(schema, "const") && schema.const !== value) return "不符合 const";
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return "不在 enum 中";
}

function inspect(schema: Fields, key: string, rule: Rule, at: string, errors: string[], unchecked: string[]) {
  const properties = object(schema.properties) ? schema.properties : {};
  const field = Object.hasOwn(properties, key) ? properties[key] : undefined;
  if (field === false || field === undefined && schema.additionalProperties === false && !schema.patternProperties) {
    errors.push(at + "：动作禁止此字段");
    return;
  }
  if (!object(field) || Array.isArray(field.type)) {
    unchecked.push(at);
    return;
  }
  if (Array.isArray(rule)) {
    for (const [i, value] of rule.entries()) {
      const issue = conflict(value, field);
      if (issue) errors.push(at + "：第 " + (i + 1) + " 个值" + issue);
    }
  } else {
    const issue = bounds(rule, field);
    if (issue) errors.push(at + "：" + issue);
  }
  const indirectEnum = (!Array.isArray(rule) || field.type === "array") && ("enum" in field || "const" in field);
  if (indirectEnum || Object.keys(field).some(key => !fieldKeys.has(key))) unchecked.push(at);
}

function actionIndex(projects: Project[]) {
  const bindings = new Map<string, { root: string; binding: unknown }>();
  const consumer = projects[0];
  const loaded = new Set(projects.map(project => project.alias));
  const indirect: string[] = [];
  // 使用方的直接模块也是动作。项目依赖只有声明 defaultAction 后才有同名动作。
  for (const [key, binding] of Object.entries(consumer.plugins)) {
    if (loaded.has(key)) continue;
    bindings.set("$" + key, { root: consumer.root, binding });
    indirect.push("$" + key + ".");
  }
  for (const { alias, root, actions, defaultAction } of projects) {
    const prefix = alias ? alias + "." : "";
    if ("$merge" in actions || "$ref" in actions) indirect.push("$" + prefix);
    for (const [key, binding] of Object.entries(actions)) {
      bindings.set("$" + prefix + key, { root, binding });
      if (alias && key === defaultAction) bindings.set("$" + alias, { root, binding });
    }
  }
  return { bindings, indirect };
}

export async function check({ name }: { name?: string }, ctx: Context) {
  const { entries, projects } = await directory(ctx, name);
  if (name && !entries.length) throw new Error("没有符合名称的条目：" + name);
  const { bindings, indirect } = actionIndex(projects);
  const files = new Map<string, Fields>();
  const errors: string[] = [];
  const unchecked: string[] = [];
  for (const entry of entries) {
    const { summary } = entry;
    const at = summary.name + " " + summary.action;
    const target = bindings.get(summary.action);
    if (!target) {
      if (indirect.some(prefix => summary.action.startsWith(prefix))) unchecked.push(at);
      else errors.push(at + "：未声明动作");
      continue;
    }
    if (!entry.groups.length) continue;
    const { binding, root } = target;
    let schema = object(binding) && !("$merge" in binding) && !("$ref" in binding) ? binding.schema : undefined;
    if (typeof schema === "string" && !schema.startsWith("$/") && !schema.includes("#/")) {
      const path = JSON.stringify([root, schema]);
      const data = files.get(path) ?? await localFile(schema, ctx, root);
      files.set(path, data);
      schema = data;
    }
    if (schema === false || object(schema) && typeof schema.type === "string" && schema.type !== "object") {
      errors.push(at + "：动作不接受对象输入");
      continue;
    }
    if (!object(schema)) {
      unchecked.push(at);
      continue;
    }
    if (Array.isArray(schema.type) || Object.keys(schema).some(key => !rootKeys.has(key))) unchecked.push(at);
    for (const [i, group] of entry.groups.entries()) {
      for (const [field, rule] of group) {
        inspect(schema, field, rule, at + ".match[" + i + "]." + field, errors, unchecked);
      }
    }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  return { total: entries.length, unchecked };
}
