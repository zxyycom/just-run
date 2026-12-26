import { realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { projectCommands, type CommandImports, type CommandTree } from "@just-run/cli/mounts";
import { terminalMode } from "@just-run/cli/output";
import { checkName, text, type Binding, type Json, type SettingsSource } from "@just-run/contracts";
import { commandFragment } from "@just-run/dsl";
import { selectCommands } from "./command-selection.ts";
import { entryInfo } from "./config.ts";
import type { ProjectDefinition } from "./manifest.ts";
import type { Pins } from "./release.ts";
import {
  candidates, findAction, openProject, publicAction, reuse, scopedDependency,
  type Completed, type Project, type ProjectSource, type Scope, type Traversal,
} from "./resolution.ts";

export type Entry = {
  name: string;
  version: string;
  project: string;
  description: string;
  example?: Json;
  examples?: Json[];
  declaredName?: string;
  defaultAction?: string;
  defaultCli?: string;
  help?: string;
} & (
  | { kind: "cli"; entry: string; manifest: string; exportName?: string; terminal?: boolean; settings?: SettingsSource }
    & (CommandTree | { tree?: never; targets?: never })
  | { kind: "action"; entry?: never; manifest?: never; settings?: SettingsSource } & Omit<Binding, "plugin">
);

type Command = Extract<Entry, { kind: "cli" }>;
type Listing = { entries: Command[]; expand: ReturnType<typeof projectCommands>["expand"] };
type Walk = Traversal & { listings: Map<string, Completed<Listing>> };
type Query = { names?: Set<string>; fragments?: Map<string, Json> };

export async function listProject(file: ProjectSource, version?: string, target?: string, kind?: Entry["kind"]): Promise<Entry[]> {
  const walk: Walk = { listings: new Map() };
  const project = await openProject(file, [], walk, { dependencies: new Map() }, version);
  // 完整列表即使没有挂载也要核验显式选版；与挂载和判重共用本层选源，点名仍按需解析。
  if (target === undefined && project.versionAlias) await project.dependency(project.versionAlias);
  const { actions, name: projectName, defaultAction, defaultCli } = project.definition;
  const entries: Entry[] = [];
  if (kind !== "cli") {
    const keys = target === undefined ? Object.keys(actions) : Object.hasOwn(actions, target) ? [target] : [];
    for (const name of keys) {
      const { info, settings } = await publicAction(project, name);
      entries.push({
        name, declaredName: name, project: projectName, defaultAction, defaultCli,
        ...info, ...settings, kind: "action",
      });
    }
  }
  if (kind !== "action") {
    const names = target === undefined ? undefined : new Set([target]);
    const commands = await declarations(project, { names }, walk);
    for (const entry of commands.entries) entries.push(entry);
  }
  return entries;
}

// 同一清单的点名、整组挂载和内部片段可能各自需要不同的依赖。
function listing(source: ProjectDefinition, parents: string[], query: Query, scope: Scope, walk: Walk): Promise<Listing> {
  const { names, fragments } = query;
  const key = JSON.stringify([source.file, names && [...names], fragments && [...fragments.keys()]]);
  return reuse(walk, walk.listings, key, parents, async next => {
    const project = await openProject(source, parents, next, scope);
    return declarations(project, query, next);
  });
}

async function declarations(project: Project, { names, fragments }: Query, walk: Walk): Promise<Listing> {
  const { definition, chain, scope } = project;
  const { file, doc, name: projectName, version, defaultAction, defaultCli } = definition;
  const origin = { project: projectName, version, defaultAction, defaultCli };
  const entries: Command[] = [];
  const selected = selectCommands(definition, names, fragments);
  const imports = await commandImports(project, selected.imports, walk);
  const commands = projectCommands({ ...definition, cli: selected.cli }, imports);
  const seen = new Set<string>();
  for (const { name, spec, targets, settings } of commands.declarations()) {
    if (names && !names.has(name)) continue;
    const at = file + " exports.cli." + name;
    checkName(name, at);
    const conflict = () => new Error(file + "：最终名称冲突 " + name);
    if (seen.has(name)) throw conflict();
    seen.add(name);
    for (const alias of candidates(definition.refs, name)) {
      if (alias === name) continue;
      const found = await project.dependency(alias);
      if (!found) continue;
      const member = name.slice(alias.length + 1);
      const child = await listing(found.definition, chain, { names: new Set([member]) }, scope, walk);
      if (child.entries.length) throw conflict();
    }
    const info = { name, declaredName: name, ...origin, kind: "cli" as const, manifest: file, settings, ...entryInfo(spec, doc, at) };
    if (targets) {
      entries.push({ ...info, entry: file, tree: spec, targets });
    } else {
      if ("native" in spec) throw new Error(at + "：需要命令入口，不能指定 native");
      const module = text(spec.module, at + ".module");
      const terminal = terminalMode(spec.output, module, at);
      entries.push({ ...info, exportName: name, entry: resolve(dirname(file), module), terminal: terminal || undefined });
    }
  }
  // 只有完整命令表能判定默认名是否存在。点名和片段挂载都可能裁掉有效的默认入口。
  if (defaultCli && !names && !fragments?.size) requireTree(definition, entries, defaultCli);
  return { entries, expand: commands.expand };
}

async function commandImports(
  project: Project, mounts: ReturnType<typeof selectCommands>["imports"], walk: Walk, pins?: Pins,
) {
  const imports: CommandImports = new Map();
  for (const [alias, mount] of mounts) {
    if (!Object.hasOwn(project.definition.refs, alias)) continue;
    const at = project.definition.file + " plugins." + alias;
    const pin = pins?.[alias];
    if (pin) {
      imports.set(alias, {
        entries: Object.keys(pin.exports.cli ?? {}).map(name => ({ name })),
        internal(pointer) { throw new Error(at + "：没有可供引用的源码声明 " + pointer); },
      });
      continue;
    }
    const dependency = await project.dependency(alias);
    if (!dependency) throw project.missing(alias).error;
    const { source, definition } = dependency;
    const fragments = new Map<string, Json>();
    for (const pointer of mount.pointers) {
      if (!source.doc) throw new Error(at + "：没有可供引用的源码声明 " + pointer);
      fragments.set(pointer, commandFragment(source.doc, pointer, source.file));
    }
    const child = await listing(definition, project.chain, { names: mount.names, fragments }, project.scope, walk);
    imports.set(alias, {
      entries: child.entries,
      internal(pointer) {
        const { spec, targets, settings } = child.expand(pointer, fragments.get(pointer));
        return { name: pointer, tree: spec, targets, settings };
      },
    });
  }
  return imports;
}

// 设置发现需要直接依赖和经公开入口转导的提供方；整个查询共用一轮选版。
export async function listProjectSettings(owner: ProjectDefinition, { globalCommands }: { globalCommands: boolean }) {
  const scope: Scope = { dependencies: new Map() };
  const walk: Walk = { listings: new Map() };
  const declarations: { source: SettingsSource; alias?: string }[] = [];
  if (owner.settings) declarations.push({ source: owner.settings });
  const roots: ProjectDefinition[] = globalCommands ? [] : [owner];
  for (const [alias, ref] of Object.entries(owner.refs)) {
    const dependency = await scopedDependency(scope, owner.file, alias, ref);
    if (!dependency) continue;
    const { definition } = dependency;
    if (definition.settings) declarations.push({ source: definition.settings, alias });
    if (globalCommands) roots.push(definition);
  }
  const commands: Command[] = [];
  for (const root of roots) {
    const { entries } = await listing(root, [], {}, scope, walk);
    for (const item of entries) commands.push(item);
  }
  const releases = new Set((await Promise.all(scope.dependencies.values())).flatMap(item =>
    item?.source.pin ? [item.source.file] : []));
  return { declarations, commands, releases };
}

// 依赖变更提交前，以候选发行入口而非磁盘旧锁检查挂载。
export async function candidateCommands(owner: ProjectDefinition, pins: Pins) {
  const walk: Walk = { listings: new Map() };
  const project = await openProject(owner, [], walk, { dependencies: new Map() });
  const imports = await commandImports(project, selectCommands(owner).imports, walk, pins);
  return projectCommands(owner, imports).declarations();
}

export async function commandTree(project: ProjectDefinition, name: string) {
  return requireTree(project, await listProject(project, undefined, name, "cli"), name);
}

function requireTree(project: ProjectDefinition, entries: Entry[], name: string) {
  const command = entries.find(entry => entry.kind === "cli" && entry.name === name);
  if (command?.kind !== "cli" || !command.tree) {
    const at = project.defaultCli === name ? " defaultCli" : " exports.cli";
    throw new Error(project.file + at + "：" + name + " 需要是已导出的命令树");
  }
  return command;
}

export async function selectAction(
  owner: ProjectDefinition, target: string, { consumer, version }: { consumer?: string; version?: string } = {},
) {
  const parents = consumer ? [await realpath(consumer)] : [];
  const project = await openProject(owner, parents, {}, { dependencies: new Map() }, version);
  const selected = await findAction(project, target, !!consumer);
  if (!selected) throw new Error(owner.file + "：未找到" + (consumer ? "公开" : "") + "动作 " + target);
  if ("unavailable" in selected) throw selected.error;
  const { name, at, module, settings } = selected;
  return { owner: selected.project.definition, name, at, module, settings };
}
