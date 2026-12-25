import { checkName, text } from "../../project/config.ts";
import { isStringArray, object, type Json } from "../../../packages/runtime/core/model.ts";

type ServiceEntry = { actions: string[]; triggers: string[] };

function selection(value: unknown, table: unknown, at: string) {
  if (!isStringArray(value) || value.length !== new Set(value).size) throw new Error(at + " 需要不重复的名称数组");
  for (const name of value) {
    checkName(name, at);
    if (!object(table) || !Object.hasOwn(table, name)) throw new Error(at + " 未找到公开声明 " + name);
  }
  return value;
}

// 仅解释服务入口引用。触发条件和运行额度由目标宿主在接入时校验。
export function serviceEntries(doc: Record<string, Json>, file: string) {
  const entries = new Map<string, ServiceEntry>();
  const exports = object(doc.exports) ? doc.exports : {};
  const { services = {} } = exports;
  if (!object(services)) throw new Error(file + " exports.services 需要具名入口");
  for (const [name, entry] of Object.entries(services)) {
    const at = file + " exports.services." + name;
    checkName(name, at);
    if (!object(entry) || Object.keys(entry).some(k => k !== "actions" && k !== "triggers")) {
      throw new Error(at + " 只接受 actions 和 triggers");
    }
    const actions = selection(entry.actions, exports.actions, at + ".actions");
    if (!actions.length) throw new Error(at + " 至少选择一项动作");
    const { triggers = [] } = entry;
    entries.set(name, { actions, triggers: selection(triggers, exports.triggers, at + ".triggers") });
  }
  if (doc.defaultService !== undefined && !entries.has(text(doc.defaultService, file + " defaultService"))) {
    throw new Error(file + " defaultService 需要指向已声明的服务入口");
  }
  return entries;
}
