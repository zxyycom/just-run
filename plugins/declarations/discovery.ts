import { dirname, resolve } from "node:path";
import { mountCommands, type CommandImports, type CommandTree } from "@just-run/cli/mounts";
import { commandManifest, commandOrigin } from "@just-run/cli/tree";
import { terminalMode } from "@just-run/cli/output";
import { checkName, text, type Binding, type Json, type SettingsSource } from "@just-run/contracts";
import { child, object } from "@just-run/contracts/values";
import { commandFragment } from "@just-run/dsl";
import { selectCommands } from "./command-selection.ts";
import { entryInfo } from "@just-run/sources/metadata";
import { entryReader, readCommands, readSearchEntries, readSettingsCommands, type ActionSource, type CommandSource, type FullManifest } from "./manifest.ts";
import { summary } from "./details.ts";
import { checkRuntime, type Pins } from "@just-run/sources/release";
import { browseSource } from "@just-run/sources/resolve";
import {
  actionEntries, candidates, openScope, reuse, scopedDependency,
  type Completed, type Opened, type Scope as ResolutionScope, type Traversal,
} from "./resolution.ts";

type Scope = ResolutionScope<CommandSource>;
type Commands = Opened<CommandSource>;

export type Entry = {
  name: string;
  version: string;
  requiredRuntime?: string;
  provider: string;
  description: string;
  example?: Json;
  examples?: Json[];
  declaredName?: string;
  defaultAction?: string;
  defaultCli?: string;
  help?: string;
  docs?: unknown;
  documentation?: unknown;
} & (
  | { kind: "cli"; entry: string; manifest: string; exportName?: string; terminal?: boolean; settings?: SettingsSource;
      capabilities?: { value: unknown; path: string } }
    & (CommandTree | { tree?: never; targets?: never })
  | { kind: "action"; entry?: never; manifest?: string; settings?: SettingsSource } & Omit<Binding, "plugin">
);

type Command = Extract<Entry, { kind: "cli" }>;

// CLI 按挂载路径浅拷贝绑定。符号键随副本传递，不进入 JSON；发现和执行可来自不同的包副本。
const runtimePath = Symbol.for("just-run.command-runtime");
type Requirement = { readonly file: string; readonly runtime: string };
type Target = { manifest: string; [runtimePath]?: readonly Requirement[] };

export function recordCommandRuntime(
  { file, runtime }: Pick<CommandSource, "file" | "runtime">,
  command: Pick<CommandTree, "targets"> | { manifest: string; targets?: never },
) {
  if (runtime === undefined) return;
  const owner = { file, runtime };
  const local = [owner];
  const targets: Iterable<Target> = command.targets ? command.targets.values() : [command];
  for (const target of targets) {
    // 要求都是精确版本。宿主若满足最外层，至多检查到内层第一个不同版本即可定位冲突。
    const conflict = target[runtimePath]?.find(item => item.runtime !== runtime);
    target[runtimePath] = conflict ? [owner, conflict] : local;
  }
}

export function checkCommandRuntime(target: Target) {
  for (const { file, runtime } of target[runtimePath] ?? []) checkRuntime(runtime, file);
}

// 挂载名属于本层，原声明身份随命令树传递，不从调用目标推断。
export function commandDeclaration(tree: CommandTree["tree"]) {
  const origin = tree[commandOrigin];
  const file = tree[commandManifest];
  if (!origin || !file) return;
  const { provider, version, name } = origin;
  return { file, provider, version, name };
}

type Listing = { entries: Command[]; expand: ReturnType<typeof mountCommands>["expand"] };
type Walk = Traversal & { listings: Map<string, Completed<Listing>> };
type Query = { names?: Set<string>; fragments?: Map<string, Json> };

function complete(source: CommandSource): source is FullManifest {
  return "actions" in source;
}

// 已选来源的本层公开名；项目版本与动作自有版本分别保留。范围组合由使用方决定。
export async function entrySummaries(
  file: string, raw?: Json, kind?: Entry["kind"], version?: string, find?: ReturnType<typeof browseSource>,
) {
  const source = await entryReader(kind, undefined, "browse")(file, raw);
  const entries = await listEntries(source, version, undefined, kind, find ? { file: source.file, find } : "browse");
  return { file: source.file, projectVersion: source.version, entries: entries.map(summary) };
}

function sourcePath(file: string, sources: Record<string, string>, path: string) {
  const pointer = sources[path] ?? path;
  return pointer.startsWith("/") ? file + "#" + pointer : resolve(dirname(file), pointer);
}

// 能力数据只随搜索返回；普通摘要、详情和运行时绑定都不增加字段。
export async function searchSummaries(file: string, raw: Json, kind?: Entry["kind"], find = browseSource(file)) {
  const source = await readSearchEntries(file, raw, kind);
  const entries = await listEntries(source, undefined, undefined, kind, { file, find });
  const summaries = entries.map(entry => {
    if (entry.kind === "cli") return {
      ...summary(entry), capabilities: entry.capabilities, declaration: entry.tree && commandDeclaration(entry.tree),
    };
    const spec = source.actions[entry.name];
    const capabilities = object(spec) && spec.capabilities !== undefined
      ? { value: spec.capabilities, path: sourcePath(file, source.sources, child("/exports/actions", entry.name) + "/capabilities") } : undefined;
    return { ...summary(entry), capabilities };
  });
  const { name, version, description, runtime } = source;
  return { name, version, description, runtime, entries: summaries };
}

export async function listEntries(
  file: string | ActionSource | CommandSource, version?: string, target?: string, kind?: Entry["kind"], mode?: Scope["mode"],
): Promise<Entry[]> {
  const source: ActionSource | CommandSource = typeof file === "string"
    ? await entryReader(kind, target, mode && "browse")(file) : file;
  if (mode === "browse") mode = { file: source.file, find: browseSource(source.file) };
  if (kind === "action") {
    if (!("actions" in source)) throw new Error(source.file + "：未读取动作");
    return actionEntries(source, version, target, undefined, mode);
  }
  if (!("cli" in source)) throw new Error(source.file + "：未读取命令");
  const walk: Walk = { listings: new Map() };
  // 完整查询的动作和命令共用一次来源选择，但各自只解释需要的声明。
  const scope: Scope = {
    read: source.sources ? (file, raw) => readSearchEntries(file, raw, "cli")
      : !mode && complete(source) && (kind === "cli" || target === undefined) ? readSettingsCommands : readCommands,
    mode,
    dependencies: new Map(), selections: kind ? undefined : new Map(),
  };
  const opened = await openScope<CommandSource>(source, [], walk, scope, version);
  if (target === undefined && opened.versionAlias) await opened.dependency(opened.versionAlias);
  const entries: Entry[] = [];
  if (!kind && complete(source)) {
    const actions = await actionEntries(source, version, target, scope.selections, mode);
    for (const item of actions) entries.push({ ...item, defaultCli: source.defaultCli });
  }
  const names = target === undefined ? undefined : new Set([target]);
  const commands = await declarations(opened, { names }, walk);
  return entries.concat(commands.entries);
}

// 同一清单的点名、整组挂载和内部片段可能各自需要不同的依赖。
function listing(source: CommandSource, parents: string[], query: Query, scope: Scope, walk: Walk): Promise<Listing> {
  const { names, fragments } = query;
  const key = JSON.stringify([source.file, names && [...names], fragments && [...fragments.keys()]]);
  return reuse(walk, walk.listings, key, parents, async next => {
    const opened = await openScope(source, parents, next, scope);
    return declarations(opened, query, next);
  });
}

async function declarations(opened: Commands, { names, fragments }: Query, walk: Walk): Promise<Listing> {
  const { definition, chain, scope } = opened;
  const { file, name: provider, version, defaultCli, runtime } = definition;
  const origin = { provider, version, defaultCli, ...(runtime && { requiredRuntime: runtime }),
    defaultAction: "defaultAction" in definition && typeof definition.defaultAction === "string" ? definition.defaultAction : undefined };
  const entries: Command[] = [];
  const selected = selectCommands(definition, names, fragments);
  const imports = await commandImports(opened, selected.imports, walk);
  const { sources } = definition;
  const commands = mountCommands({
    ...definition, cli: selected.cli, sourcePath: sources && (path => sourcePath(file, sources, path)),
  }, imports);
  const seen = new Set<string>();
  for (const { name, spec, targets, settings, description, capabilities } of commands.declarations()) {
    if (names && !names.has(name)) continue;
    const at = file + " exports.cli." + name;
    checkName(name, at);
    const conflict = () => new Error(file + "：最终名称冲突 " + name);
    if (seen.has(name)) throw conflict();
    seen.add(name);
    for (const alias of candidates(definition.refs, name)) {
      if (alias === name) continue;
      const found = await opened.dependency(alias);
      if (!found) continue;
      const member = name.slice(alias.length + 1);
      const child = await listing(found.definition, chain, { names: new Set([member]) }, scope, walk);
      if (child.entries.length) throw conflict();
    }
    const info = { name, declaredName: name, ...origin, kind: "cli" as const, manifest: file, settings,
      ...entryInfo(spec, at), ...(capabilities && { capabilities }) };
    if (description) info.description = description;
    if (targets) {
      entries.push({ ...info, entry: file, tree: spec, targets });
    } else {
      if ("native" in spec) throw new Error(at + "：需要命令入口，不能指定 native");
      const module = text(spec.module, at + ".module");
      const terminal = terminalMode(spec.output, module, at);
      entries.push({ ...info, docs: spec.docs, documentation: spec.documentation,
        exportName: name, entry: resolve(dirname(file), module), terminal: terminal || undefined });
    }
  }
  // 只有完整命令表能判定默认名是否存在。点名和片段挂载都可能裁掉有效的默认入口。
  if (defaultCli && !names && !fragments?.size) requireTree(definition, entries, defaultCli);
  if (definition.runtime) for (const entry of entries) recordCommandRuntime(definition, entry);
  return { entries, expand: commands.expand };
}

async function commandImports(
  opened: Commands, mounts: ReturnType<typeof selectCommands>["imports"], walk: Walk, pins?: Pins,
) {
  const imports: CommandImports = new Map();
  for (const [alias, mount] of mounts) {
    if (!Object.hasOwn(opened.definition.refs, alias)) continue;
    const at = opened.definition.file + " plugins." + alias;
    const pin = pins?.[alias];
    if (pin) {
      imports.set(alias, {
        entries: Object.keys(pin.exports.cli ?? {}).map(name => ({ name })),
        internal(pointer) { throw new Error(at + "：没有可供引用的源码声明 " + pointer); },
      });
      continue;
    }
    const dependency = await opened.dependency(alias);
    if (!dependency) throw opened.missing(alias).error;
    const { source, definition } = dependency;
    const fragments = new Map<string, Json>();
    for (const pointer of mount.pointers) {
      if (!source.doc) throw new Error(at + "：没有可供引用的源码声明 " + pointer);
      fragments.set(pointer, commandFragment(source.doc, pointer, source.file, definition.sources));
    }
    const child = await listing(definition, opened.chain, { names: mount.names, fragments }, opened.scope, walk);
    imports.set(alias, {
      entries: child.entries,
      internal(pointer) {
        const { spec, targets, settings, capabilities } = child.expand(pointer, fragments.get(pointer), pointer.slice(1));
        recordCommandRuntime(definition, { targets });
        return { name: pointer, tree: spec, targets, settings, capabilities };
      },
    });
  }
  return imports;
}

// 设置发现需要直接依赖和经公开入口转导的提供方；整个查询共用一轮选版。
export async function listDeclaredSettings(owner: CommandSource, { globalCommands }: { globalCommands: boolean }) {
  const scope: Scope = { read: readSettingsCommands, dependencies: new Map() };
  const walk: Walk = { listings: new Map() };
  const declarations: { source: SettingsSource; alias?: string }[] = [];
  if (owner.settings) declarations.push({ source: owner.settings });
  const roots: CommandSource[] = globalCommands ? [] : [owner];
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
export async function candidateCommands(owner: CommandSource, pins: Pins) {
  const walk: Walk = { listings: new Map() };
  const opened = await openScope(owner, [], walk, { read: readCommands, dependencies: new Map() });
  const imports = await commandImports(opened, selectCommands(owner).imports, walk, pins);
  return mountCommands(owner, imports).declarations();
}

export async function commandTree(source: CommandSource, name: string) {
  return requireTree(source, await listEntries(source, undefined, name, "cli"), name);
}

function requireTree(source: CommandSource, entries: Entry[], name: string) {
  const command = entries.find(entry => entry.kind === "cli" && entry.name === name);
  if (command?.kind !== "cli" || !command.tree) {
    const at = source.defaultCli === name ? " defaultCli" : " exports.cli";
    throw new Error(source.file + at + "：" + name + " 需要是已导出的命令树");
  }
  return command;
}
