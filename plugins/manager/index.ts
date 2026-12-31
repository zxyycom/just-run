import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { globalFile, globalManifest } from "@just-run/sources/cache";
import { queryDependencies, queryEntries } from "./discovery.ts";
import { searchEntries } from "./search.ts";
import { checkAliasVersion, consumerManifest } from "./target.ts";
import { invocation } from "@just-run/cli/invocation";
import { readDescription } from "@just-run/declarations/artifact";
import { inspectManifest } from "@just-run/declarations/manifest";
import { text, isStringArray, plainObject } from "@just-run/contracts/values";
import { command, terminal } from "@just-run/cli/terminal";
import { parseRequest, readDocument } from "@just-run/dsl/document";

function fields(input: unknown, operation: string, allowed: readonly string[]) {
  if (!plainObject(input)) throw new Error(operation + "：需要参数对象");
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new Error(operation + "：不支持字段 " + key);
  }
  return input;
}

function targetFile(directory: unknown, global: unknown, allowNode = false) {
  if (directory !== undefined && global !== undefined) throw new Error("in 和 global 互斥");
  if (global !== undefined && global !== true) throw new Error("global 必须为 true");
  return global === true ? undefined : consumerManifest(directory, allowNode);
}

// 固定制品不携带作者构建器；随版动作使用同版启动器与资源。
declare const __JR_FIXED_MINI__: true;
async function managementHost(operation: ManagementOperation) {
  const configured = (import.meta as ImportMeta & { jrLauncher?: unknown }).jrLauncher;
  const host = invocation.getStore();
  const launcherEntry = typeof configured === "string" ? configured : host?.globalLauncherEntry;
  let resources = typeof configured === "string" ? dirname(configured) : undefined;
  if (!resources && host?.launcherEntry && (operation === "install" || operation === "add")) {
    const description = await readDescription(host.launcherEntry, "global-jr", []);
    if (description?.provider === "just-run" && description.resources.includes("packages/bundled.json")) {
      resources = dirname(await realpath(host.launcherEntry));
    }
  }
  const buildAuthor = typeof __JR_FIXED_MINI__ === "undefined"
    ? async (file: string, dist: string, feed: string) => (await import("@just-run/build/author")).buildAuthor(file, dist, feed)
    : undefined;
  return { launcherEntry, resources, buildAuthor };
}

const managementFields = {
  install: ["target", "source", "frozenLockfile"],
  add: ["target"],
  use: ["target", "source"],
  update: ["target", "latest"],
  remove: ["target"],
  link: ["target"],
  unlink: ["target"],
};
type ManagementOperation = keyof typeof managementFields;

function management(operation: ManagementOperation, defaultTarget: "explicit" | "command" = "explicit") {
  const linkOnly = operation === "link" || operation === "unlink";
  const allowed = [...(linkOnly ? ["global"] : ["in", "global"]), ...managementFields[operation]];
  return async (input: unknown) => {
    const { in: directory, global, target, source, latest, frozenLockfile } = fields(input, operation, allowed);
    const { manageDependencies } = await import("@just-run/install");
    if (linkOnly) {
      if (global !== undefined && global !== true) throw new Error(operation + " 只作用于全局环境");
      return manageDependencies(operation, { target }, await managementHost(operation));
    }
    if (defaultTarget === "explicit" && directory === undefined && global === undefined) {
      throw new Error("写入需要指定 in 或 global: true");
    }
    const file = await targetFile(directory, global, operation !== "use");
    return manageDependencies(operation, { target, source, latest, frozenLockfile }, { ...await managementHost(operation), consumerManifest: file });
  };
}

export const install = management("install");
export const add = management("add");
export const use = management("use");
export const update = management("update");
export const remove = management("remove");
export const link = management("link");
export const unlink = management("unlink");
export async function switchSource(input: unknown) {
  if (!plainObject(input) || input.global !== true) throw new Error("换源只作用于全局环境，请明确指定 global: true");
  const { global, ...args } = input;
  const { manageDependencies } = await import("@just-run/install");
  return manageDependencies("switch-source", args);
}
export const setup = async (input: unknown) => {
  const { apply, remove, profile } = fields(input, "setup", ["apply", "remove", "profile"]);
  const { setup: setupPath } = await import("./setup.ts");
  return setupPath({ apply, remove, profile });
};

function optionalText(value: unknown, name: string) {
  return value === undefined ? undefined : text(value, name);
}

// 查询描述复用 CLI 的投影，其中未声明的可选字段可能是 undefined。动作省略这些字段，保留 null。
function omitUndefinedFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitUndefinedFields);
  if (!plainObject(value)) return value;
  const entries: [string, unknown][] = [];
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) entries.push([key, omitUndefinedFields(item)]);
  }
  return Object.fromEntries(entries);
}

// 发行源和独立制品自带查询范围，不能同时指定本地或全局环境。
function queryFile({ in: directory, global, source, artifact }: Record<string, unknown>) {
  if (source === undefined && artifact === undefined) return targetFile(directory, global);
  if (directory !== undefined || global !== undefined) {
    throw new Error((source !== undefined ? "source" : "artifact") + " 不能和 in 或 global 并用");
  }
}

export async function deps(input: unknown) {
  const query = fields(input, "deps", ["in", "global", "source", "alias"]);
  return omitUndefinedFields(await queryDependencies({
    alias: optionalText(query.alias, "alias"), source: optionalText(query.source, "source"),
  }, await queryFile(query)));
}

export async function search(input: unknown) {
  const query = fields(input, "search", ["in", "global", "from", "version", "kind", "text", "match", "status", "capabilities"]);
  const { kind, match, status, capabilities } = query;
  const from = optionalText(query.from, "from");
  const version = optionalText(query.version, "version");
  if (kind !== undefined && kind !== "plugin" && kind !== "action" && kind !== "cli") {
    throw new Error("--kind 需要 plugin、cli 或 action");
  }
  if (version !== undefined && !from) throw new Error("search 临时选版需要 --in 和 --from");
  checkAliasVersion(query.in, version);
  if (capabilities !== undefined) {
    if (!from) throw new Error("直接传 capabilities 需要指定 from");
    fields(capabilities, "capabilities", ["plugin", "actions", "cli"]);
  }
  const local = await targetFile(query.in, query.global);
  const file = local ?? await globalFile();
  return searchEntries({
    from, version, kind, text: optionalText(query.text, "text"), match, status, capabilities,
  }, file ? { file, doc: await readDocument(file), global: !local } : undefined);
}

function expectedEntry(value: unknown) {
  if (value === undefined) return;
  const expected = fields(value, "show.expected", ["file", "provider", "projectVersion", "version", "declaration"]);
  const declaration = expected.declaration === undefined ? undefined
    : fields(expected.declaration, "show.expected.declaration", ["file", "provider", "name", "version"]);
  return {
    file: text(expected.file, "expected.file"), provider: text(expected.provider, "expected.provider"),
    projectVersion: text(expected.projectVersion, "expected.projectVersion"), version: text(expected.version, "expected.version"),
    declaration: declaration && {
      file: text(declaration.file, "expected.declaration.file"), provider: text(declaration.provider, "expected.declaration.provider"),
      name: text(declaration.name, "expected.declaration.name"), version: text(declaration.version, "expected.declaration.version"),
    },
  };
}

export async function show(input: unknown) {
  const query = fields(input, "show", ["in", "global", "name", "source", "from", "version", "kind", "path", "artifact", "expected"]);
  if (query.from !== undefined) checkAliasVersion(query.in, query.version);
  return omitUndefinedFields(await queryEntries({
    name: optionalText(query.name, "name"), from: optionalText(query.from, "from"),
    source: optionalText(query.source, "source"), version: optionalText(query.version, "version"),
    kind: optionalText(query.kind, "kind"), path: optionalText(query.path, "path"),
    artifact: optionalText(query.artifact, "artifact"), expected: expectedEntry(query.expected),
  }, await queryFile(query)));
}

export const exec = terminal<{ in?: string; version?: string; from: string; command: string; args: string[] }>(async input => {
  const { in: directory, version, from, command, args } = fields(input, "exec", ["in", "version", "from", "command", "args"]);
  if (!isStringArray(args)) throw new Error("exec 需要字符串参数数组 args");
  const { invokeDependency } = await import("./dispatch.ts");
  return invokeDependency(text(from, "from"), text(command, "command"), args, {
    in: optionalText(directory, "--in"), version: optionalText(version, "--version"),
  });
});

export async function inspect(input: unknown) {
  const { file, in: directory, global } = fields(input, "inspect", ["file", "in", "global"]);
  if (directory === undefined && global === undefined) return inspectManifest(optionalText(file, "file"));
  if (file !== undefined) throw new Error("清单文件与 in 或 global 不能同时指定");
  return inspectManifest(await targetFile(directory, global) ?? globalManifest());
}

// CLI 沿用已选中的命令环境，并将同一业务结果适配为终端协议。
function cliManagement(operation: ManagementOperation) {
  return command(management(operation, "command"));
}
export const cliInstall = cliManagement("install");
export const cliAdd = cliManagement("add");
export const cliUse = cliManagement("use");
export const cliSwitchSource = command(input => switchSource({ ...input, global: true }));
export const cliUpdate = cliManagement("update");
export const cliRemove = cliManagement("remove");
export const cliLink = command(link);
export const cliUnlink = command(unlink);
export const cliSetup = command(setup);
export const cliDeps = command(deps);
export const cliShow = command(show);
export const cliInspect = command(inspect);

function searchOption(value: string | undefined, option: string) {
  if (value === undefined) return;
  try {
    return parseRequest(value, "json");
  } catch (cause) {
    throw new Error(option + "：" + (cause instanceof Error ? cause.message : "需要 JSON"), { cause });
  }
}

export const cliSearch = command<Record<string, string>>(input => search({
  ...input, match: searchOption(input.match, "--match"), capabilities: searchOption(input.capabilities, "--capabilities"),
}));

export const invoke = terminal<{ args: string[] }>(async ({ args }) => {
  if (!isStringArray(args)) throw new Error("命令需要字符串参数数组 args");
  const { invokeCommand } = await import("./dispatch.ts");
  return invokeCommand(args, await consumerManifest());
});
