import { authorCommand } from "../../src/build.ts";
import { requireProject } from "../../src/manifest.ts";
import { command } from "../just-run/terminal.ts";

// 作者请求的 $input 是 { file, args }，目录按声明顺序传入。
export const pack = command<{ out?: string }>(async ({ out }) =>
  authorCommand(await requireProject(), "pack", out === undefined ? [] : [out]));
export const build = command<{ out?: string }>(async ({ out }) =>
  authorCommand(await requireProject(), "build", out === undefined ? [] : [out]));
export const publish = command<{ dir?: string; feed?: string }>(async ({ dir, feed }) =>
  authorCommand(await requireProject(), "publish", [dir, feed].filter(path => path !== undefined)));
