import { dirname, resolve } from "node:path";
import { runCommand } from "@just-run/cli/tree";
import { commandTarget, runAction } from "@just-run/cli/target";
import { executeAction } from "@just-run/execution";
import { sameLocation } from "@just-run/paths/location";
import type { Entry } from "@just-run/declarations/discovery";
import { loadModule } from "./modules.ts";
import { readRoutes, openActions, runRequest } from "./requests.ts";

// 分派完成前不加载业务模块。依赖转导只改命令名，目标仍相对声明它的清单解析。
export async function runStructuredCommand(
  cli: Extract<Entry, { kind: "cli" }>, args: string[], { invocation = cli.name, version: selection }: {
    invocation?: string; version?: string;
  } = {},
) {
  return runCommand(cli.name, cli.tree, args, async (key, input, context) => {
    const binding = cli.targets?.get(key);
    if (!binding) throw new Error(cli.manifest + "：缺少命令绑定 " + cli.name);
    const { manifest, target, version } = binding;
    const base = dirname(manifest);
    const command = { ...context, commandDir: base };
    const at = manifest + " " + cli.name;
    const ref = commandTarget(target, at);
    if (ref.kind === "module") {
      const module = await loadModule(ref, base, at, { version });
      return runAction(cli.name, input, new Map([[cli.name, module]]), undefined, command);
    }
    const selected = sameLocation(manifest, cli.manifest) ? selection : undefined;
    if (ref.kind === "request") return runRequest(resolve(base, ref.path), manifest, input, selected);
    const env = openActions(await readRoutes(manifest), selected);
    try {
      return await executeAction(env, ref.action, input, command);
    } finally {
      await env.close();
    }
  }, invocation);
}
