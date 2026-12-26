import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { moduleParts, object, type Binding, type Json, type Load } from "@just-run/contracts";
import { asJson } from "@just-run/contracts/json";
import { nested } from "@just-run/contracts/slots";
import { executeAction } from "@just-run/execution";
import { bindModule } from "./bind.ts";
import { actionFields, isLocalModule, selectAction, type ActionDeclarations } from "./declarations.ts";

const unsupported = ["runtime", "auth", "authorization", "permissions", "schedule", "scheduler"];
const unsupportedAction = [...unsupported, "deployment", "limits"];

function localAction(source: ActionDeclarations, name: string, deployment?: Record<string, Json>) {
  if (deployment && Object.hasOwn(deployment, name)) {
    throw new Error(source.file + " deployment." + name + "：已指定部署，不能改为本地执行");
  }
  const action = selectAction(source, name, false);
  if (!action) throw new Error(source.file + " $" + name + "：未绑定实例");
  const { module, at, spec, options } = action;
  if (spec.hosted) throw new Error(at + ".hosted：动作要求托管，不能在本地执行");
  if (options.uses !== undefined) throw new Error(at + ".uses：需要调度器");
  for (const key of unsupportedAction) {
    if (key in spec) throw new Error(at + "." + key + "：本地动作入口不支持此约束");
  }
  // plugins 同时声明依赖；选源字段与本地模块混写时不能跳过依赖解析。
  if (Object.hasOwn(source.plugins, name)) {
    for (const key of ["package", "release", "project", "source", "optional"]) {
      if (key in spec) throw new Error(at + "." + key + "：不能与本地模块并用");
    }
  }
  if (!module) throw new Error(at + "：需要本地 JS/TS 模块");
  const entry = moduleParts(module, at);
  if (!isLocalModule(entry.path)) throw new Error(at + "：只支持本地 JS/TS 模块，不能加载 " + entry.path);

  async function bind(): Promise<Binding> {
    const url = pathToFileURL(resolve(dirname(source.file), entry.path));
    const namespace: unknown = await import(url.href).catch((cause: unknown) => {
      throw new Error(at + "：无法加载模块 " + entry.path + "，请检查路径、语法及依赖", { cause });
    });
    return bindModule(namespace, entry, at, options);
  }
  let ready: Promise<Binding> | undefined;
  return { options, load: () => ready ??= bind() };
}

// 每次调用只保留本次选过的绑定。回调实参可能引入占位时还没有的槽位，仍由执行器调用 load 补齐。
function localLoader(source: ActionDeclarations, deployment?: Record<string, Json>): Load {
  const selected = new Map<string, ReturnType<typeof localAction>>();
  return async (name, input) => {
    const needed = new Map<string, ReturnType<typeof localAction>>();
    function visit(name: string, value?: Json) {
      const action = selected.get(name) ?? localAction(source, name, deployment);
      selected.set(name, action);
      needed.set(name, action);
      if (value === undefined) return;
      for (const call of nested(action.options, value).values()) {
        visit(call.action, call.callback ? undefined : call.input);
      }
    }
    visit(name, input);
    const registry = new Map<string, Binding>();
    for (const [key, action] of needed) registry.set(key, await action.load());
    return registry;
  };
}

export async function callAction(path: string, name: string, input: Json): Promise<Json> {
  const { declarations, fields } = await actionFields(path, undefined, ["deployment", ...unsupported]);
  const { file, limits } = declarations;
  for (const key of unsupported) {
    if (key in fields) throw new Error(file + " " + key + "：本地动作入口不支持此约束");
  }
  if (limits !== undefined) throw new Error(file + " limits：需要调度器");
  const { deployment } = fields;
  if (deployment !== undefined && (!object(deployment) || "$merge" in deployment || "$ref" in deployment)) {
    throw new Error(file + " deployment：无法确认本地动作的部署");
  }
  return executeAction({ load: localLoader(declarations, deployment) }, name, asJson(input, "$" + name));
}
