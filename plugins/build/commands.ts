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

export const bundle = command<{ out: string; jr: string; project?: string; config?: string }>(async input => {
  if (!input.out || !input.jr) throw new Error("用法：bundle <out> --jr <构建目录> [--project <项目目录> [--config <项目内路径>]]");
  const { bundle: createBundle } = await import("../delivery/bundle.ts");
  return createBundle(input.out, { jr: input.jr, project: input.project, config: input.config });
});
