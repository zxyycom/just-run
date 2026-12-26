import { join } from "node:path";
import { declaredRequest } from "@just-run/build/author";
import { command } from "@just-run/cli/terminal";
import { readActions } from "@just-run/declarations/manifest";
import { bundleArtifact, parseBundle } from "./artifact.ts";

// 仅 --in 指定的作者可以接管打包；纯 JR 包与当前目录的作者命令无关。
export const bundleCommand = command<{ out: string; jr: string; in?: string; config?: string }>(async ({ in: directory, ...input }) => {
  if (input.config !== undefined && directory === undefined) throw new Error("--config 需要 --in");
  const preset = parseBundle({ ...input, directory });
  const { out, jr, config } = preset;
  if (directory) {
    const definition = await readActions(join(directory, "jr.yaml"), undefined, ["commands"]);
    const request = declaredRequest({ file: definition.file, commands: definition.doc.commands }, "bundle");
    if (request) {
      const { runAuthorRequest } = await import("@just-run/local/requests");
      const args = [out, "--jr", jr, "--in", directory];
      if (config !== undefined) args.push("--config", config);
      return runAuthorRequest(definition, request, args);
    }
  }
  return bundleArtifact(preset);
});
