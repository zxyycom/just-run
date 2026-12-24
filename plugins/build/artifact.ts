import { join } from "node:path";
import { text } from "../../src/config.ts";
import { readProjectDefinition, type ProjectDefinition } from "../../src/manifest.ts";
import { isStringArray, object } from "../../src/model.ts";
import type { BundleOptions } from "../delivery/bundle.ts";
import type { BindingChoices } from "./composition.ts";
import { build } from "./index.ts";
import type { PackOptions } from "./package.ts";

export type ArtifactRequest =
  | (PackOptions & { target: "build"; project: string; out?: string; bindings?: BindingChoices })
  | (PackOptions & { target: "pack"; project: string; out?: string })
  | (BundleOptions & { target: "bundle"; out: string });

function selectedEntries(value: unknown): PackOptions["entries"] {
  if (value === undefined) return;
  if (!object(value)) throw new Error("entries：需要 cli、actions 名称数组");
  for (const [kind, names] of Object.entries(value)) {
    if (kind !== "cli" && kind !== "actions") throw new Error("entries：不支持 " + kind);
    if (!isStringArray(names) || names.some(name => !name.trim()) || new Set(names).size !== names.length) {
      throw new Error("entries." + kind + "：需要非空且不重复的入口名");
    }
  }
  return value;
}

function choices<const T extends string>(value: unknown, key: string, valid: readonly T[]) {
  if (value === undefined) return;
  if (!object(value)) throw new Error(key + "：需要名称到 " + valid.join(" 或 ") + " 的映射");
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
  if (!object(input)) throw new Error("builder.build：需要构建参数对象");
  const allowed = ["target", "project", "out", "jr", "config", "entries", "bindings", "packages"];
  for (const key of Object.keys(input)) if (!allowed.includes(key)) throw new Error("builder.build：不支持参数 " + key);
  const { target = "build" } = input;
  if (target !== "build" && target !== "pack" && target !== "bundle") throw new Error("target：需要 build、pack 或 bundle");
  const path = (key: string) => input[key] === undefined ? undefined : text(input[key], key);
  const project = path("project"), out = path("out"), jr = path("jr"), config = path("config");
  const entries = selectedEntries(input.entries);
  const bindings = choices(input.bindings, "bindings", ["include", "omit"]);
  const packages = choices(input.packages, "packages", ["inline", "external"]);
  if (target === "bundle") {
    if (!out || !jr) throw new Error("bundle 需要 out 和 jr");
    if (config && !project) throw new Error("config 需要 project");
    if (!project && bindings && Object.keys(bindings).length) throw new Error("bindings 需要 project");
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

export async function artifact(input: unknown) {
  return executeArtifact(parseArtifact(input));
}

export async function executeArtifact(request: ArtifactRequest, supplied?: ProjectDefinition) {
  if (request.target === "bundle") {
    const { bundle } = await import("../delivery/bundle.ts");
    const { out, jr, project, config, bindings } = request;
    const result = await bundle(out, { jr, project, config, bindings });
    return { target: "bundle" as const, path: result.file, ...result };
  }
  const { project, out, entries, packages } = request;
  const definition = supplied ?? await readProjectDefinition(join(project, "jr.yaml"));
  const args = out === undefined ? [] : [out];
  if (request.target === "pack") {
    const { packPlugin } = await import("./package.ts");
    const result = await packPlugin(definition, args, { packages, entries });
    return { target: "pack" as const, path: result.file, ...result };
  }
  const result = await build({ definition, args }, { entries, bindings: request.bindings, packages });
  return { target: "build" as const, path: result.directory, ...result };
}
