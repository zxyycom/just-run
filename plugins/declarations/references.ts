import { dirname, isAbsolute, resolve } from "node:path";
import { child, object, plainObject, pointerParts } from "@just-run/contracts";
import { manifestReferences } from "@just-run/dsl";
import { moduleParts, readDocument } from "@just-run/project/config";
import { isPackageRef, projectRef } from "@just-run/project/references";
import { commandPath, isInlineCommand } from "@just-run/contracts/commands";
import { commandReference } from "@just-run/cli/mounts";
import { commandTarget } from "@just-run/cli/target";

type Phase = "runtime" | "build" | "dev";
type Kind = "module" | "project" | "resource" | "data" | "package";
type Reference = { field: string; path: string; phase: Phase; kind: Kind };

// 字段使用展开后的 JSON Pointer，便于调用方定位实际生效的声明。
export async function references(input: unknown): Promise<Reference[]> {
  if (!plainObject(input) || !Object.hasOwn(input, "file") || typeof input.file !== "string" || !isAbsolute(input.file)
    || Object.keys(input).some(key => key !== "file")) {
    throw new Error("references 需要 file（项目清单绝对路径）");
  }
  const file = input.file;
  const base = dirname(file);
  const { value, files } = manifestReferences(await readDocument(file), file);
  const result: Reference[] = [];
  function phaseAt(at: string): Phase {
    if (/^\/(resources|buildRuntime|buildWorkers)(\/|$)/.test(at)) return "build";
    if (/^\/commands(\/|$)/.test(at)) return "dev";
    if (at.startsWith("/plugins/") && object(value.plugins)) {
      const [, key] = pointerParts(at);
      if (object(value.plugins[key]) && value.plugins[key].dev === true) return "dev";
    }
    return "runtime";
  }
  function add(field: string, path: string, kind: Kind, phase = phaseAt(field)) {
    if (!path) return;
    result.push({ field, path: kind === "package" ? path : resolve(base, path), kind, phase });
  }
  function addModule(field: string, spec: string) {
    if (/\.ya?ml$/i.test(spec)) add(field, spec, "data");
    else add(field, moduleParts(spec, field).path, "module");
  }
  for (const [field, names] of files) {
    for (const name of names) add(field, name, "data");
  }
  function schemas(spec: Record<string, unknown>, at: string) {
    for (const key of ["schema", "resultSchema"]) {
      if (typeof spec[key] === "string") add(child(at, key), spec[key], "data");
    }
  }
  function action(spec: unknown, at: string) {
    if (typeof spec === "string") return addModule(at, spec);
    if (!object(spec)) return;
    if (typeof spec.module === "string") addModule(child(at, "module"), spec.module);
    // 与 nativePlugin 一致：无目录分隔符的程序由 PATH 查找，参数不按清单目录解析。
    if (typeof spec.native === "string" && /[/\\]/.test(spec.native)) add(child(at, "native"), spec.native, "resource");
    schemas(spec, at);
    if (object(spec.callbacks)) for (const [key, item] of Object.entries(spec.callbacks)) {
      if (object(item)) schemas(item, child(child(at, "callbacks"), key));
    }
    if (object(spec.declaration) && typeof spec.declaration.file === "string") {
      add(child(child(at, "declaration"), "file"), spec.declaration.file, "module", "build");
    }
  }
  if (object(value.plugins)) for (const [name, spec] of Object.entries(value.plugins)) {
    const at = child("/plugins", name);
    const ref = projectRef(spec, at, true, name);
    if (!ref) action(spec, at);
    else if (typeof ref === "string") {
      if (!/^https?:/i.test(ref)) add(object(spec) ? child(at, "module") : at, ref, "project");
    } else if (isPackageRef(ref)) add(child(at, "package"), ref.package, "package");
  }
  function commandCall(target: string, at: string) {
    try {
      const entry = commandTarget(target, at);
      if (entry.kind === "module") add(at, entry.path, "module");
      if (entry.kind === "request") add(at, entry.path, "data");
    } catch {
      // 无效目标由命令加载器诊断。
    }
  }
  function command(spec: unknown, at: string, root: boolean) {
    if (typeof spec === "string") {
      if (commandReference(spec) || spec.endsWith("#cli")) return;
      if (root && !spec.startsWith("$")) add(at, spec, "module");
      else commandCall(spec, at);
      return;
    }
    if (!object(spec)) return;
    if (root && ("module" in spec || "native" in spec)) {
      if (typeof spec.module === "string") add(child(at, "module"), spec.module, "module");
      return;
    }
    if (typeof spec.call === "string") commandCall(spec.call, child(at, "call"));
    if (spec.commands !== undefined) commandTable(spec.commands, child(at, "commands"));
    else if (spec.call === undefined) for (const [key, item] of Object.entries(spec)) {
      if (isInlineCommand(key)) command(item, child(at, key), false);
    }
  }
  function commandTable(table: unknown, at: string, top = false) {
    if (!object(table)) return;
    if (Array.isArray(table.$merge)) {
      table.$merge.forEach((part, i) => commandTable(part, child(child(at, "$merge"), i), top));
      return;
    }
    for (const [key, item] of Object.entries(table)) {
      const signature = top ? commandPath(key, at) : undefined;
      command(item, child(at, key), signature?.words.length === 1 && !signature.syntax);
    }
  }
  if (object(value.exports)) {
    if (object(value.exports.actions)) for (const [key, item] of Object.entries(value.exports.actions)) {
      action(item, child("/exports/actions", key));
    }
    commandTable(value.exports.cli, "/exports/cli", true);
  }
  if (object(value.commands)) for (const [key, item] of Object.entries(value.commands)) {
    if (typeof item === "string") add(child("/commands", key), item, "data");
  }
  for (const group of ["buildRuntime", "buildWorkers"]) {
    const entries = value[group];
    if (!object(entries)) continue;
    for (const [key, item] of Object.entries(entries)) {
      const at = child("/" + group, key);
      if (typeof item === "string") add(at, item, "module");
      else if (group === "buildRuntime" && object(item)) {
        for (const field of ["module", "start"]) {
          if (typeof item[field] === "string") add(child(at, field), item[field], "module");
        }
      }
    }
  }
  const { resources, settings } = value;
  if (Array.isArray(resources)) {
    resources.forEach((item, i) => {
      if (typeof item === "string") add(child("/resources", i), item, "resource");
    });
  } else if (typeof resources === "string") add("/resources", resources, "resource");
  else if (object(resources) && typeof resources.call === "string") {
    add("/resources/call", moduleParts(resources.call, "/resources/call").path, "module");
  }
  if (object(settings) && typeof settings.schema === "string") add("/settings/schema", settings.schema, "data");
  return result;
}
