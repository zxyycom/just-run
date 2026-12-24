import { join } from "node:path";
import { readProjectDefinition, type ProjectDefinition } from "../../src/manifest.ts";
import { isStringArray, object, type Json } from "../../src/model.ts";
import { build } from "./index.ts";

type Entries = { cli?: string[]; actions?: string[] };
type Bindings = Record<string, "include" | "omit">;
type Packages = Record<string, "inline" | "external">;
export type ArtifactRequest =
  | { target: "build"; project: string; out?: string; entries?: Entries; bindings?: Bindings; packages?: Packages }
  | { target: "pack"; project: string; out?: string; entries?: Entries; packages?: Packages }
  | { target: "bundle"; out: string; jr: string; project?: string; config?: string; bindings?: Bindings };

// CLI 和动作共用边界校验；动作不会分派作者命令。
export function parseArtifact(input: unknown): ArtifactRequest {
  if (!object(input)) throw new Error("builder.build：需要构建参数对象");
  const data = input;
  const allowed = ["target", "project", "out", "jr", "config", "entries", "bindings", "packages"];
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error("builder.build：不支持参数 " + key);
  const target = input.target ?? "build";
  if (target !== "build" && target !== "pack" && target !== "bundle") throw new Error("target：需要 build、pack 或 bundle");
  function path(key: string) {
    const value = data[key];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !value.trim()) throw new Error(key + "：需要非空路径");
    return value;
  }
  const project = path("project"), out = path("out"), jr = path("jr"), config = path("config");
  const rawEntries = input.entries;
  if (rawEntries !== undefined && (!object(rawEntries) || Object.entries(rawEntries).some(([key, value]) =>
    !["cli", "actions"].includes(key) || !isStringArray(value) || value.some(name => !name.trim()) || new Set(value).size !== value.length))) {
    throw new Error("entries：需要 cli、actions 名称数组且不能重复");
  }
  const entries = rawEntries as Entries | undefined;
  function choices<T extends string>(value: unknown, key: string, valid: readonly T[]): Record<string, T> | undefined {
    if (value === undefined) return;
    if (!object(value) || Object.entries(value).some(([name, choice]) => !name.trim() || typeof choice !== "string" || !valid.some(item => item === choice))) {
      throw new Error(key + "：需要名称到 " + valid.join(" 或 ") + " 的映射");
    }
    return value as Record<string, T>;
  }
  const bindings = choices(input.bindings, "bindings", ["include", "omit"] as const);
  const packages = choices(input.packages, "packages", ["inline", "external"] as const);
  if (target === "bundle") {
    if (!out || !jr) throw new Error("bundle 需要 out 和 jr");
    if (config && !project) throw new Error("config 需要 project");
    if (entries !== undefined || packages !== undefined) throw new Error("bundle 不支持 entries 或 packages");
    return { target, out, jr, project, config, bindings };
  }
  if (!project) throw new Error("project：需要项目目录");
  if (jr !== undefined || config !== undefined) throw new Error("jr、config 仅适用于 bundle");
  if (target === "pack") {
    if (bindings !== undefined) throw new Error("pack 不支持 bindings");
    return { target, project, out, entries, packages };
  }
  if (packages && Object.values(packages).some(value => value === "external")) throw new Error("build 必须自足，不能 external");
  return { target, project, out, entries, bindings, packages };
}

export async function artifact(input: Json) {
  return executeArtifact(parseArtifact(input));
}

export async function executeArtifact(request: ArtifactRequest, supplied?: ProjectDefinition) {
  if (request.target === "bundle") {
    const { bundle } = await import("../delivery/bundle.ts");
    const { out, jr, project, config, bindings } = request;
    const result = await bundle(out, { jr, project, config, bindings });
    return { target: "bundle" as const, path: result.file, ...result };
  }
  const definition = supplied ?? await readProjectDefinition(join(request.project, "jr.yaml"));
  if (request.target === "pack") {
    const { packPlugin } = await import("./package.ts");
    const result = await packPlugin(definition, request.out === undefined ? [] : [request.out], { packages: request.packages, entries: request.entries });
    return { target: "pack" as const, path: result.file, ...result };
  }
  const { entries, bindings, packages } = request;
  const result = await build({ definition, args: request.out === undefined ? [] : [request.out] }, { entries, bindings, packages });
  return { target: "build" as const, path: result.directory, ...result };
}
