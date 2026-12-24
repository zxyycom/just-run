import { join } from "node:path";
import { authorCommand } from "../../src/build.ts";
import { requireProject } from "../../src/manifest.ts";
import { command } from "../just-run/terminal.ts";
import { executeArtifact, parseArtifact } from "./artifact.ts";

// 作者请求的 $input 是 { file, args }，目录按声明顺序传入。
export const packCommand = command<{ out?: string }>(async ({ out }) =>
  authorCommand(await requireProject(), "pack", out === undefined ? [] : [out]));
export const buildCommand = command<{ out?: string }>(async ({ out }) =>
  authorCommand(await requireProject(), "build", out === undefined ? [] : [out]));
export const publishCommand = command<{ dir?: string; feed?: string }>(async ({ dir, feed }) =>
  authorCommand(await requireProject(), "publish", [dir, feed].filter(path => path !== undefined)));

export const bundleCommand = command<{ out: string; jr: string; project?: string; config?: string }>(async input => {
  const preset = parseArtifact({ ...input, target: "bundle" });
  if (preset.target !== "bundle" || !preset.project) return executeArtifact(preset);
  const { out, jr, project, config } = preset;
  const args = [out, "--jr", jr, "--project", project];
  if (config !== undefined) args.push("--config", config);
  return authorCommand(join(project, "jr.yaml"), "bundle", args, preset);
});
