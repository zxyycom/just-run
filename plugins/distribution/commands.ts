import { join } from "node:path";
import { declaredRequest } from "@just-run/build/author";
import { command } from "@just-run/cli/terminal";
import { readAll } from "@just-run/declarations/manifest";
import { runAuthorRequest } from "@just-run/local/requests";
import { bundleArtifact, parseBundle } from "./artifact.ts";

// 仅 --in 指定的作者可以接管打包；纯 JR 包与当前目录的作者命令无关。
export const bundleCommand = command<{ out: string; jr: string; in?: string; config?: string }>(async ({ in: directory, ...input }) => {
  if (input.config !== undefined && directory === undefined) throw new Error("--config 需要 --in");
  const preset = parseBundle({ ...input, project: directory });
  const { project, out, jr, config } = preset;
  if (project) {
    const definition = await readAll(join(project, "jr.yaml"));
    const request = declaredRequest(definition, "bundle");
    if (request) {
      const args = [out, "--jr", jr, "--in", project];
      if (config !== undefined) args.push("--config", config);
      return runAuthorRequest(definition, request, args);
    }
  }
  return bundleArtifact(preset);
});
