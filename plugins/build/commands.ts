import { authorCommand } from "./author.ts";
import { artifact } from "./artifact.ts";
import { regularFile } from "@just-run/paths";
import { requireManifest } from "@just-run/sources/dependencies";
import { command } from "@just-run/cli/terminal";

// 作者请求的 $input 是 { file, args }，目录按声明顺序传入。
export const packCommand = command<{ out?: string }>(async ({ out }) => {
  if (!await regularFile("jr.yaml") && await regularFile("package.json")) {
    return artifact({ target: "pack", directory: process.cwd(), out });
  }
  return authorCommand(await requireManifest(), "pack", out === undefined ? [] : [out]);
});
export const buildCommand = command<{ out?: string }>(async ({ out }) =>
  authorCommand(await requireManifest(), "build", out === undefined ? [] : [out]));
export const publishCommand = command<{ dir?: string; feed?: string }>(async ({ dir, feed }) =>
  authorCommand(await requireManifest(), "publish", [dir, feed].filter(path => path !== undefined)));
