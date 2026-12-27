import {
  bindingChoices, executeArtifact, parseArtifact as parseBuild, type ArtifactRequest as BuildRequest,
} from "@just-run/build/artifact";
import { optionalDirectory } from "@just-run/build/inputs";
import { plainObject, text } from "@just-run/contracts/values";
import type { BundleOptions } from "@just-run/delivery";

type BundleRequest = BundleOptions & { target: "bundle"; out: string };
export type ArtifactRequest = BuildRequest | BundleRequest;

export function parseBundle(input: Record<string, unknown>): BundleRequest {
  for (const key of Object.keys(input)) {
    if (!["target", "out", "jr", "directory", "project", "config", "bindings"].includes(key)) {
      throw new Error("bundle 不支持参数 " + key);
    }
  }
  if (input.out === undefined || input.jr === undefined) throw new Error("bundle 需要 out 和 jr");
  const out = text(input.out, "out"), jr = text(input.jr, "jr");
  const directory = optionalDirectory(input);
  const config = input.config === undefined ? undefined : text(input.config, "config");
  const bindings = bindingChoices(input.bindings);
  if (config && !directory) throw new Error("config 需要 directory");
  if (!directory && bindings && Object.keys(bindings).length) throw new Error("bindings 需要 directory");
  return { target: "bundle", out, jr, directory, config, bindings };
}

export function parseArtifact(input: unknown): ArtifactRequest {
  if (!plainObject(input)) throw new Error("builder.build：需要构建参数对象");
  if (input.target === "bundle") return parseBundle(input);
  if (input.target !== undefined && input.target !== "build" && input.target !== "pack") {
    throw new Error("target：需要 build、pack 或 bundle");
  }
  return parseBuild(input);
}

export async function bundleArtifact({ target, out, ...options }: BundleRequest) {
  const { bundle } = await import("@just-run/delivery");
  const result = await bundle(out, options);
  return { target, path: result.file, ...result };
}

// 随版动作选择内置目标；只有命令入口才分派作者请求。
export async function artifact(input: unknown) {
  const request = parseArtifact(input);
  return request.target === "bundle" ? bundleArtifact(request) : executeArtifact(request);
}
