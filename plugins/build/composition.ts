import { dirname, resolve } from "node:path";
import { nested } from "../../src/bindings.ts";
import { bindingOptions, checkName, moduleParts, readDocument } from "../../src/config.ts";
import { object, type Binding, type Json } from "../../src/model.ts";
import { expand } from "../../src/request.ts";
import { projectRef } from "../../src/install-release.ts";
import { writeTerminal } from "../../src/terminal.ts";

export type EntryKind = "cli" | "actions";
type Local = Pick<Binding, "slots" | "readOnly"> & {
  spec: Record<string, unknown>; at: string; base: string; alias?: string;
};

// 构建时只读声明，不加载作者代码，也不把开发依赖带进公开组合。
export async function compositionBindings(file: string, plugins: unknown, actions: unknown) {
  const locals = new Map<string, Local>();
  async function add(name: string, value: unknown, file: string, at: string, alias?: string) {
    checkName(name, at);
    if (locals.has(name)) throw new Error(at + "：最终名称冲突");
    const spec = typeof value === "string" ? { module: value } : value;
    if (!object(spec)) throw new Error(at + "：需要模块声明");
    const base = dirname(file);
    const { slots, readOnly } = await bindingOptions({ slots: spec.slots, readOnly: spec.readOnly }, base, at);
    locals.set(name, { at, spec, slots, readOnly, base, alias });
  }
  for (const [group, entries] of [["plugins", plugins], ["exports.actions", actions]] as const) {
    if (entries === undefined) continue;
    if (!object(entries)) throw new Error(file + " " + group + "：需要具名对象");
    for (const [name, value] of Object.entries(entries)) {
      const at = file + " " + group + "." + name;
      const ref = group === "plugins" && projectRef(value, at, true);
      if (!ref) {
        await add(name, value, file, at);
        continue;
      }
      const { selectProject } = await import("../../src/install.ts");
      const child = await selectProject(file, name, ref);
      const doc = child.doc ?? await readDocument(child.file);
      if (!object(doc) || !object(doc.exports) || !object(doc.exports.actions)) continue;
      for (const [key, action] of Object.entries(doc.exports.actions)) {
        checkName(key, child.file);
        await add(name + "." + key, action, child.file, child.file + " exports.actions." + key, name);
      }
    }
  }
  locals.delete("input");
  return locals;
}

// 每次执行按原表达式身份绑定固定槽位。只有 get/call 访问时才调用子函数。
const glue = `
function invoke(fn, action, input, readOnly, entries) {
  const slots = new Map(entries);
  async function access(expr, explicit, replacement) {
    const slot = slots.get(expr);
    if (!slot) {
      if (!explicit) return expr;
      throw new Error(action + "：call 需要已声明槽位中的调用表达式");
    }
    if ((!explicit || readOnly) && !slot.readOnly) throw new Error(action + "：只能读取只读动作");
    if (replacement !== undefined && slot.fixed) throw new Error(action + "：固定组合不支持替换带槽位的输入");
    const arg = replacement === undefined ? expr[slot.key] : replacement;
    if (!slot.result) {
      slot.arg = structuredClone(arg);
      slot.result = Promise.resolve().then(() => slot.run(structuredClone(slot.arg)));
    } else if (!isDeepStrictEqual(arg, slot.arg)) {
      throw new Error(action + "：同一调用位置不能更换参数");
    }
    return structuredClone(await slot.result);
  }
  return fn(input, { action, input, get: v => access(v, false), call: (v, arg) => access(v, true, arg) });
}
`;

export async function compositionEntry(
  locals: ReadonlyMap<string, Local>, source: string, kind: EntryKind, readOnly: boolean,
  embedded: Set<string>, terminal = false,
) {
  const request = await readDocument(source);
  if (!object(request) || "tasks" in request || "variants" in request || "schedule" in request) {
    throw new Error(source + "：固定组合仅支持不带调度的单根 run 请求");
  }
  const [task] = expand(request, locals);
  if (readOnly && task.action !== "input" && !locals.get(task.action)?.readOnly) {
    throw new Error(source + "：只读组合只能调用只读动作 $" + task.action);
  }
  const imports: string[] = [];
  const quote = JSON.stringify;
  function bind(name: string, input: Json): string {
    if (name === "input") return "() => snapshot";
    const local = locals.get(name);
    if (!local) throw new Error(source + "：固定组合需要本地绑定 $" + name);
    const { spec, at, base, alias } = local;
    if (alias) embedded.add(alias);
    const unsupported = ["callbacks", "uses", "schema", "resultSchema", "declaration", "native"].find(k => k in spec);
    if (unsupported) throw new Error(at + "：固定组合不支持 " + unsupported);
    const { path, member = "default" } = moduleParts(typeof spec.module === "string" ? spec.module : "", at);
    if (!/\.[cm]?[jt]s$/.test(path) || /^https?:/i.test(path)) {
      throw new Error(at + "：固定组合需要本地 JS/TS 函数，可用 # 指定导出");
    }
    const fn = "fn" + imports.length;
    imports.push(`import { ${quote(member)} as ${fn} } from ${quote(resolve(base, path))};`);
    const slots = [];
    for (const call of nested(local, input).values()) {
      const access = call.path.slice(1).split("/").map(part =>
        "[" + quote(part.replaceAll("~1", "/").replaceAll("~0", "~")) + "]").join("");
      const child = locals.get(call.action);
      const readOnly = call.action === "input" || !!child?.readOnly;
      const run = bind(call.action, call.input);
      slots.push(`[data${access}, {key:${quote("$" + call.action)}, readOnly:${readOnly}, fixed:${!!child?.slots?.length}, run:${run}}]`);
    }
    return `data => invoke(${fn}, ${quote(name)}, data, ${!!local.readOnly}, [${slots.join(",")}])`;
  }

  const root = bind(task.action, task.input);
  const print = terminal ? "(" + writeTerminal.toString() + ")(result)" : "console.log(JSON.stringify(result))";
  const command = "const result = await run(process.argv.slice(2)); " + print + ";";
  return `import { isDeepStrictEqual } from "node:util";
${imports.join("\n")}
${glue}
async function run(value) {
  const snapshot = structuredClone(value);
  const data = JSON.parse(${quote(quote(task.input))});
  return structuredClone(await (${root})(data));
}
${kind === "cli" ? command : "export default run;"}
`;
}
