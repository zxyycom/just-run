import { join } from "node:path";
import { readAll, type FullManifest } from "@just-run/declarations/manifest";
import { exactVersion } from "@just-run/sources/release";
import { packageName } from "@just-run/sources/package-name";
import { text, isStringArray, plainObject } from "@just-run/contracts/values";
import { build } from "./index.ts";
import { requireDirectory } from "./inputs.ts";
import type { PackOptions } from "./package.ts";
import { withVersion } from "./version.ts";

export type ArtifactRequest =
  | (Omit<PackOptions, "dependencies" | "tsconfig"> & { target: "build"; directory: string; out?: string })
  | (PackOptions & { target: "pack"; directory: string; out?: string });

function selectedEntries(value: unknown): PackOptions["entries"] {
  if (value === undefined) return;
  if (!plainObject(value)) throw new Error("entries：需要 cli、actions 或 modules 名称数组");
  for (const [kind, names] of Object.entries(value)) {
    if (kind !== "cli" && kind !== "actions" && kind !== "modules") throw new Error("entries：不支持 " + kind);
    if (!isStringArray(names) || names.some(name => !name.trim()) || new Set(names).size !== names.length) {
      throw new Error("entries." + kind + "：需要非空且不重复的入口名");
    }
  }
  return value;
}

function choices<const T extends string>(value: unknown, key: string, valid: readonly T[]) {
  if (value === undefined) return;
  if (!plainObject(value)) throw new Error(key + "：需要名称到 " + valid.join(" 或 ") + " 的映射");
  const selected: Record<string, T> = Object.create(null);
  for (const [name, choice] of Object.entries(value)) {
    const mode = valid.find(item => item === choice);
    if (!name.trim() || !mode) throw new Error(key + "." + name + "：需要 " + valid.join(" 或 "));
    selected[name] = mode;
  }
  return selected;
}

export function bindingChoices(value: unknown) {
  return choices(value, "bindings", ["include", "omit"]);
}

// CLI 和动作共用边界校验；动作不会分派作者命令。
export function parseArtifact(input: unknown): ArtifactRequest {
  if (!plainObject(input)) throw new Error("builder.build：需要构建参数对象");
  const { target = "build" } = input;
  if (target !== "build" && target !== "pack") throw new Error("target：需要 build 或 pack");
  const allowed = ["target", "directory", "project", "out", "entries", "bindings", "packages", "version", "dependencies", "tsconfig"];
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error("builder.build：不支持参数 " + key);
  const path = (key: string) => input[key] === undefined ? undefined : text(input[key], key);
  const directory = requireDirectory(input), out = path("out");
  const entries = selectedEntries(input.entries);
  if (target !== "pack" && (entries?.modules !== undefined || input.tsconfig !== undefined)) {
    throw new Error("entries.modules 和 tsconfig 仅适用于 pack");
  }
  const bindings = bindingChoices(input.bindings);
  const packages = choices(input.packages, "packages", ["inline", "external"]);
  const version = input.version;
  if (version !== undefined && !exactVersion(version)) throw new Error("version：需要精确版本");
  let dependencies: Record<string, string> | undefined;
  if (input.dependencies !== undefined) {
    if (!plainObject(input.dependencies)) throw new Error("dependencies：需要包名到精确版本的映射");
    const selected: Record<string, string> = Object.create(null);
    for (const [name, value] of Object.entries(input.dependencies)) {
      packageName(name, "dependencies");
      if (!exactVersion(value)) throw new Error("dependencies." + name + "：需要精确版本");
      selected[name] = value;
    }
    dependencies = selected;
  }
  if (target === "pack") {
    return { target, directory, out, entries, bindings, packages, version, dependencies, tsconfig: path("tsconfig") };
  }
  if (dependencies !== undefined) throw new Error("build 不支持 dependencies");
  if (packages && Object.values(packages).some(value => value === "external")) throw new Error("build 必须自足，不能 external");
  return { target, directory, out, entries, bindings, packages, version };
}

export async function artifact(input: unknown) {
  return executeArtifact(parseArtifact(input));
}

export async function executeArtifact(request: ArtifactRequest, supplied?: FullManifest) {
  const { directory, out, entries, bindings, packages, version } = request;
  const args = out === undefined ? [] : [out];
  if (request.target === "pack") {
    const { packPlugin } = await import("./package.ts");
    const result = await packPlugin(supplied ?? directory, args, {
      packages, entries, bindings, version, dependencies: request.dependencies, tsconfig: request.tsconfig,
    });
    return { target: "pack" as const, path: result.file, ...result };
  }
  const original = supplied ?? await readAll(join(directory, "jr.yaml"));
  const definition = version === undefined ? original : withVersion(original, version);
  const result = await build({ definition, args }, { entries, bindings, packages });
  return { target: "build" as const, path: result.directory, ...result };
}
