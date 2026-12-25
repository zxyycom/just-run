import { openExecution } from "../project/project-entry.ts";
import { plainObject } from "../contracts/model.ts";
import { localRuntime } from "../execution/local.ts";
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
  if (typeof source !== "string" && (!plainObject(source)
    || (source.global !== undefined && source.global !== true)
    || (source.project === undefined && source.global !== true))) {
    throw new Error("需要清单文件、项目目录或显式 global: true");
  }
  let env: Awaited<ReturnType<typeof openExecution>> | undefined = await openExecution(source, options.version);
  const local = localRuntime(env);
  const pending = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;

  // 服务连接只跟踪已发出的请求；项目还要等待正在解析绑定的调用退出。
  async function track<T>(work: Promise<T>) {
    pending.add(work);
    try {
      return await work;
    } finally {
      pending.delete(work);
    }
  }

  return {
    ...local,
    async call(name, input, options) {
      if (!env) throw new Error("$" + name + "：环境已关闭");
      return options?.id !== undefined || env.hosted(name)
        ? track(env.call(name, input, options))
        : local.call(name, input, options);
    },
    async submit(name, input, options) {
      if (!env) throw new Error("$" + name + "：环境已关闭");
      return track(env.submit(name, input, options));
    },
    close() {
      if (closing) return closing;
      const current = env!;
      env = undefined;
      return closing = Promise.all([local.close(), current.close(), Promise.allSettled(pending)]).then(() => {});
    },
  };
}
