import { dirname, resolve } from "node:path";
import { checkSchemas, digest, nested, preflight } from "./bindings.ts";
import { loadModule, moduleParts } from "./config.ts";
import { hostedFiles } from "./hosted-files.ts";
import type { ProjectRef } from "./install-release.ts";
import type { ProjectDefinition } from "./manifest.ts";
import { compose, type Binding, type Json, type Quotas } from "./model.ts";
import { runComposition, selectAction } from "./project.ts";
import { expandRequest } from "./request.ts";

type Selected = Awaited<ReturnType<typeof selectAction>>;
type Activate = (revision: string) => Promise<Binding>;

// 选定一次声明和请求。第二阶段只从已核对的副本加载，不再对作者目录做选源或读文件。
type ProjectTarget = {
  owner: string; alias: string; action: string; source: ProjectRef;
  provider: ProjectDefinition; packageVersion?: string;
};

export async function prepareProject(stage: string, target: ProjectTarget, limits: Quotas) {
  const { owner: consumer, alias, action, source, provider, packageVersion } = target;
  const files = hostedFiles(stage);
  const declarations: unknown[] = [];
  const root = await selectAction(provider, action, consumer);
  if (packageVersion && root.owner === provider && provider.doc.version === undefined && root.settings.version === "local") {
    root.settings.version = packageVersion;
  }

  function checkLimits(uses: Quotas | undefined, at: string) {
    for (const key of Object.keys(uses ?? {})) {
      if (!Object.hasOwn(limits, key)) throw new Error(at + "：共享 limits 未定义额度 " + key);
    }
  }

  async function prepare(entry: Selected, parents: string[]): Promise<Activate> {
    const { owner, name, at, module, settings } = entry;
    if (!module) throw new Error(at + "：native 仅用于本地运行，托管请使用 JS/TS 动作");
    checkSchemas(settings, at);
    checkLimits(settings.uses, at + ".uses");
    const { path, member } = moduleParts(module, at);
    declarations.push([owner.file, owner.name, owner.version, name, module, settings]);
    if (/\.[cm]?[jt]s$/i.test(path)) {
      const staged = await files.stage(owner, path);
      return revision => loadModule({ path: staged, member }, dirname(owner.file), at, { ...settings, revision });
    }
    if (member || !/\.ya?ml$/i.test(path)) throw new Error(at + "：需要 JS/TS 或 YAML 组合");
    const file = resolve(dirname(owner.file), path);
    if (parents.includes(file)) throw new Error(file + "：组合循环引用");
    const raw = await files.request(owner, path);
    const children = new Map<string, Activate>();
    const slots = new Map<string, Selected["settings"]>([["input", { version: "local", readOnly: true }]]);
    // 每解析一层槽位，重新按该层的调用边界展开 $merge；普通数据里的 $ 键不是依赖。
    function missing() {
      const pending = new Set<string>();
      function visit(key: string, input?: Json) {
        if (key === "input") return;
        const binding = slots.get(key);
        if (!binding) pending.add(key);
        else if (input !== undefined) {
          for (const call of nested(binding, input).values()) visit(call.action, call.callback ? undefined : call.input);
        }
      }
      const expanded = expandRequest(raw, slots, { deferUnknown: true });
      for (const task of expanded.tasks) visit(task.action, task.input);
      return { pending, expanded };
    }
    let request = missing();
    while (request.pending.size) {
      for (const key of request.pending) {
        const target = await selectAction(owner, key);
        children.set(key, await prepare(target, [...parents, file]));
        slots.set(key, target.settings);
      }
      request = missing();
    }

    const { expanded } = request;
    checkLimits(expanded.schedule?.limits, file + " schedule.limits");
    preflight(expanded.tasks, slots);
    if (settings.readOnly && expanded.tasks.some(task => !slots.get(task.action)?.readOnly)) {
      throw new Error(file + "：只读组合只能调用只读动作");
    }
    return async revision => {
      const registry = new Map<string, Binding>();
      for (const [key, activate] of children) registry.set(key, await activate(revision));
      return {
        ...settings, revision, [compose]: true,
        plugin: { default: (input, ctx) => runComposition({ file, request: expanded }, input, registry, ctx, ctx.action + ".") },
      };
    };
  }

  const activate = await prepare(root, []);
  const fingerprint = digest([consumer, alias, action, source, provider.file, provider.name, provider.version,
    packageVersion, declarations, files.identity()]);
  return { activate, fingerprint, version: root.settings.version };
}
