import { dirname, relative, resolve } from "node:path";
import { digest } from "@just-run/contracts/json";
import { checkSchemas } from "@just-run/schema";
import { preflight } from "@just-run/schema/preflight";
import { loadModule } from "@just-run/local/modules";
import { hostedFiles } from "./files.ts";
import type { DependencyRef } from "@just-run/sources/references";
import { readDependencies } from "@just-run/sources/dependencies";
import { checkRuntime } from "@just-run/sources/release";
import { selectDependency } from "@just-run/sources/resolve";
import { readActions, type ActionSource } from "@just-run/declarations/manifest";
import { compose, moduleParts, type Binding, type Json, type Quotas } from "@just-run/contracts";
import { runComposition } from "@just-run/local/requests";
import { selectAction } from "@just-run/declarations/resolution";
import { rejectRelations, compileResourceDemand } from "@just-run/execution/policy";
import { type expandRequest, prepareRequest } from "@just-run/dsl/request";

type Selected = Awaited<ReturnType<typeof selectAction>>;

// 静态绑定和动态接入都只按使用方声明选源。授权看声明，发行绑定还要核对实际选中的源。
export async function selectHostedDependency(consumerManifest: string, alias: string, version?: string) {
  const { refs, runtime } = await readDependencies(consumerManifest);
  checkRuntime(runtime, consumerManifest);
  if (!Object.hasOwn(refs, alias)) throw new Error(consumerManifest + "：未声明依赖 " + alias);
  const source = refs[alias];
  return { source, selected: await selectDependency(consumerManifest, alias, source, version) };
}

// 托管要冻结模块读取的资源；根动作和组合里的跨清单动作都需要这份声明。
export function readHostedActions(file: string, raw?: Json) {
  return readActions(file, raw, ["resources"]);
}

// 首次激活和归档恢复共用同一份已解析的调用树。保留组合的展开结果、槽位及实例名，
// 恢复时无需重新解析使用方的项目锁、作者清单或外置 Schema。
export type ActionPlan = { settings: Selected["settings"] } & (
  | { path: string; member?: string; at: string }
  | { file: string; request: ReturnType<typeof expandRequest>; children: [string, ActionPlan][] }
);

export async function activateHostedAction(stage: string, plan: ActionPlan, revision: string): Promise<Binding> {
  if ("path" in plan) {
    return loadModule({ path: plan.path, member: plan.member ?? "default" }, stage, plan.at, { ...plan.settings, revision });
  }
  const registry = new Map<string, Binding>();
  for (const [key, child] of plan.children) registry.set(key, await activateHostedAction(stage, child, revision));
  const { file, request } = plan;
  return {
    ...plan.settings, revision, [compose]: true,
    plugin: { default: (input, ctx) => runComposition({ file, request }, input, registry, ctx, ctx.action + ".") },
  };
}

// 具名发行来源在原单、动作归档和接入授权的摘要中一直用 project 表示发行名。
export function frozenSource(source: DependencyRef) {
  if (typeof source === "string" || !("release" in source)) return source;
  const { release, ...rest } = source;
  return { project: release, ...rest };
}

type HostedActionTarget = {
  consumer: string; alias: string; action: string; source: DependencyRef;
  provider: ActionSource; packageVersion?: string; attachment?: string;
};

// 选定一次声明和请求。第二阶段只从已核对的副本加载，不再对作者目录做选源或读文件。
export async function prepareHostedAction(stage: string, target: HostedActionTarget, limits: Quotas) {
  const { consumer, alias, action, source, provider, packageVersion } = target;
  const files = hostedFiles(stage);
  const declarations: unknown[] = [];
  const root = await selectAction(provider, action, { consumer, read: readHostedActions });
  if (packageVersion && root.owner === provider && provider.doc.version === undefined && root.settings.version === "local") {
    root.settings.version = packageVersion;
  }

  function checkLimits(uses: Quotas | undefined, at: string) {
    for (const key of Object.keys(uses ?? {})) {
      if (!Object.hasOwn(limits, key)) throw new Error(at + "：共享 limits 未定义额度 " + key);
    }
  }

  async function prepare(entry: Selected, parents: string[]): Promise<ActionPlan> {
    const { owner, name, at, module, settings } = entry;
    if (!module) throw new Error(at + "：native 仅用于本地运行，托管请使用 JS/TS 动作");
    checkSchemas(settings, at);
    checkLimits(settings.uses, at + ".uses");
    const { path, member } = moduleParts(module, at);
    declarations.push([owner.file, owner.name, owner.version, name, module, settings]);
    if (/\.[cm]?[jt]s$/i.test(path)) {
      const staged = await files.stage(owner, path);
      return { settings, path: relative(stage, staged), member, at };
    }
    if (member || !/\.ya?ml$/i.test(path)) throw new Error(at + "：需要 JS/TS 或 YAML 组合");
    const file = resolve(dirname(owner.file), path);
    if (parents.includes(file)) throw new Error(file + "：组合循环引用");
    const raw = await files.request(owner, path);
    const children: [string, ActionPlan][] = [];
    const slots = new Map<string, Selected["settings"]>([["input", { version: "local", readOnly: true }]]);
    // 每解析一层槽位，重新按该层的调用边界展开 $merge；普通数据里的 $ 键不是依赖。
    const expand = prepareRequest(raw, { deferUnknown: true });
    let expanded = expand(slots);
    rejectRelations(expanded.schedule, file + " 组合内部");
    while (expanded.pending) {
      for (const key of expanded.pending) {
        const target = await selectAction(owner, key, { read: readHostedActions });
        children.push([key, await prepare(target, [...parents, file])]);
        slots.set(key, target.settings);
      }
      expanded = expand(slots);
    }

    if (expanded.schedule) {
      try {
        const demand = compileResourceDemand(limits, expanded.schedule);
        // 图可能合法，但某个已声明动作的初始份数在换算时溢出。
        for (const [, child] of children) if (child.settings.uses) demand(child.settings.uses);
      } catch (error) {
        throw new Error(file + " schedule：" + (error instanceof Error ? error.message : "资源策略无效"), { cause: error });
      }
    }
    preflight(expanded.tasks, slots);
    if (settings.readOnly && expanded.tasks.some(task => !slots.get(task.action)?.readOnly)) {
      throw new Error(file + "：只读组合只能调用只读动作");
    }
    return { settings, file, request: expanded, children };
  }

  const plan = await prepare(root, []);
  // 同一使用方的同一别名也可能用于静态 catalog；动态接入不能改写它的 pin 和重跑权限。
  const original = digest([consumer, alias, action, frozenSource(source), provider.file, provider.name, provider.version,
    packageVersion, declarations, files.identity()]);
  const fingerprint = target.attachment === undefined ? original : digest(["attachment", target.attachment, original]);
  return { activate: () => activateHostedAction(stage, plan, fingerprint),
    archive: { format: 1, revision: fingerprint, plan, ...files.layout() },
    fingerprint, version: root.settings.version, settings: root.settings,
    development: () => ({ ...files.development(dirname(provider.file)), declarations }) };
}
