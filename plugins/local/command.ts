import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { callCommand } from "@just-run/cli/context";
import { commandTarget } from "@just-run/cli/mounts";
import { runCommand } from "@just-run/cli/tree";
import { sameLocation } from "@just-run/paths/location";
import { checkCommandRuntime, type Entry } from "@just-run/declarations/discovery";

// 分派完成前不加载业务模块。依赖转导只改命令名，目标仍相对声明它的清单解析。
export async function runStructuredCommand(
  cli: Extract<Entry, { kind: "cli" }>, args: string[], { invocation = cli.name, version: selection }: {
    invocation?: string; version?: string;
  } = {},
) {
  return runCommand(cli.name, cli.tree, args, async (key, input, context) => {
    const binding = cli.targets?.get(key);
    if (!binding) throw new Error(cli.manifest + "：缺少命令绑定 " + cli.name);
    checkCommandRuntime(binding);
    const { manifest, target } = binding;
    const base = dirname(manifest);
    const command = { ...context, commandDir: base };
    const at = manifest + " " + cli.name;
    const ref = commandTarget(target, at);
    if (ref.kind === "module") {
      const file = resolve(base, ref.path);
      const module: Record<string, unknown> = await import(pathToFileURL(file).href).catch((cause: unknown) => {
        throw new Error(at + "：无法加载命令 " + ref.path + "，请检查模块路径、语法及依赖", { cause });
      });
      return callCommand(module[ref.member], cli.name, input, command, target);
    }
    const { readRoutes, openActions, runRequest } = await import("./requests.ts");
    const selected = sameLocation(manifest, cli.manifest) ? selection : undefined;
    if (ref.kind === "request") return runRequest(resolve(base, ref.path), manifest, input, selected);
    const { executeAction } = await import("@just-run/execution");
    const env = openActions(await readRoutes(manifest), selected);
    try {
      return await executeAction(env, ref.action, input, command);
    } finally {
      await env.close();
    }
  }, invocation);
}
