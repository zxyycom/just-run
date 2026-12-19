import { openExecution } from "../../src/project-entry.ts";
import { localRuntime } from "./local.ts";
import type { LocalRuntime } from "./runtime.ts";
import type { Service } from "./service.ts";

export interface ProjectRuntime extends LocalRuntime {
  call: Service["call"];
  submit: Service["submit"];
}

export async function openProject(
  source: string | { project: string; global?: never } | { global: true; project?: never },
  options: { version?: string } = {},
): Promise<ProjectRuntime> {
  if (typeof source !== "string" && (!source || typeof source !== "object"
    || (source.global !== undefined && source.global !== true)
    || (source.project === undefined && source.global !== true))) {
    throw new Error("需要清单文件、项目目录或显式 global: true");
  }
  let env: Awaited<ReturnType<typeof openExecution>> | undefined = await openExecution(source, options.version);
  const local = localRuntime({ load: env.load, limits: env.limits });
  let closing: Promise<void> | undefined;
  return {
    ...local,
    async call(name, input, options) {
      if (!env) throw new Error("$" + name + "：环境已关闭");
      return options?.id !== undefined || env.hosted(name)
        ? env.call(name, input, options)
        : local.call(name, input, options);
    },
    async submit(name, input, options) {
      if (!env) throw new Error("$" + name + "：环境已关闭");
      return env.submit(name, input, options);
    },
    close() {
      if (closing) return closing;
      const current = env!;
      env = undefined;
      return closing = Promise.all([local.close(), current.close()]).then(() => {});
    },
  };
}
