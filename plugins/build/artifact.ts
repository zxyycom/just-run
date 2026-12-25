import { join } from "node:path";
import { readProjectDefinition, type ProjectDefinition } from "@just-run/project";
import { exactVersion } from "@just-run/project/release";
import { packageName } from "@just-run/project/package-name";
import { text, isStringArray, plainObject } from "@just-run/contracts";
import type { BundleOptions } from "@just-run/delivery";
import { build } from "./index.ts";
import type { PackOptions } from "./package.ts";
import { withVersion } from "./version.ts";

export type ArtifactRequest =
  | (Omit<PackOptions, "dependencies" | "tsconfig"> & { target: "build"; project: string; out?: string })
  | (PackOptions & { target: "pack"; project: string; out?: string })
  | (BundleOptions & { target: "bundle"; out: string });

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

// CLI 和动作共用边界校验；动作不会分派作者命令。
export function parseArtifact(input: unknown): ArtifactRequest {
  if (!plainObject(input)) throw new Error("builder.build：需要构建参数对象");
  const allowed = ["target", "project", "out", "jr", "config", "entries", "bindings", "packages", "version", "dependencies", "tsconfig"];
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error("builder.build：不支持参数 " + key);
  const { target = "build" } = input;
  if (target !== "build" && target !== "pack" && target !== "bundle") throw new Error("target：需要 build、pack 或 bundle");
  const path = (key: string) => input[key] === undefined ? undefined : text(input[key], key);
  const project = path("project"), out = path("out"), jr = path("jr"), config = path("config");
  const entries = selectedEntries(input.entries);
  if (target !== "pack" && (entries?.modules !== undefined || input.tsconfig !== undefined)) {
    throw new Error("entries.modules 和 tsconfig 仅适用于 pack");
  }
  const bindings = choices(input.bindings, "bindings", ["include", "omit"]);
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
  if (target === "bundle") {
    if (version !== undefined || dependencies !== undefined) throw new Error("bundle 不支持 version 或 dependencies");
    if (!out || !jr) throw new Error("bundle 需要 out 和 jr");
    if (config && !project) throw new Error("config 需要 project");
    if (!project && bindings && Object.keys(bindings).length) throw new Error("bindings 需要 project");
    if (entries !== undefined || packages !== undefined) throw new Error("bundle 不支持 entries 或 packages");
    return { target, out, jr, project, config, bindings };
  }
  if (!project) throw new Error("project：需要项目目录");
  if (jr !== undefined || config !== undefined) throw new Error("jr、config 仅适用于 bundle");
  if (target === "pack") {
    return { target, project, out, entries, bindings, packages, version, dependencies, tsconfig: path("tsconfig") };
  }
  if (dependencies !== undefined) throw new Error("build 不支持 dependencies");
  if (packages && Object.values(packages).some(value => value === "external")) throw new Error("build 必须自足，不能 external");
  return { target, project, out, entries, bindings, packages, version };
}

export async function artifact(input: unknown) {
  return executeArtifact(parseArtifact(input));
}

export async function executeArtifact(request: ArtifactRequest, supplied?: ProjectDefinition) {
  if (request.target === "bundle") {
    const { bundle } = await import("@just-run/delivery");
    const { out, jr, project, config, bindings } = request;
    const result = await bundle(out, { jr, project, config, bindings });
    return { target: "bundle" as const, path: result.file, ...result };
  }
  const { project, out, entries, bindings, packages, version } = request;
  const args = out === undefined ? [] : [out];
  if (request.target === "pack") {
    const { packPlugin } = await import("./package.ts");
    const result = await packPlugin(supplied ?? project, args, {
      packages, entries, bindings, version, dependencies: request.dependencies, tsconfig: request.tsconfig,
    });
    return { target: "pack" as const, path: result.file, ...result };
  }
  const original = supplied ?? await readProjectDefinition(join(project, "jr.yaml"));
  const definition = version === undefined ? original : withVersion(original, version);
  const result = await build({ definition, args }, { entries, bindings, packages });
  return { target: "build" as const, path: result.directory, ...result };
}
