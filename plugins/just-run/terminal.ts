import { success, type Terminal } from "../cli/command.ts";
import { object } from "../../packages/runtime/core/model.ts";
import { NativeExit } from "../native-process/binding.ts";

// 通用 CLI 会把抛出的异常转为退出码 1。先在 Just Run 边界保留原生诊断。
export function failed(error: unknown): Terminal {
  const message = "Just Run 失败：" + (error instanceof Error ? error.message : "未知错误");
  const exitCode = error instanceof NativeExit ? error.exitCode : 1;
  const detail = error instanceof NativeExit && error.output !== undefined ? JSON.stringify(error.output) : message;
  return { stdout: "", stderr: detail + "\n", exitCode };
}

export function terminal<T extends object>(work: (input: T) => Promise<Terminal>) {
  return async (input: T): Promise<Terminal> => {
    try {
      if (!object(input)) throw new Error("命令需要参数对象");
      return await work(input);
    } catch (error) {
      return failed(error);
    }
  };
}

export function json(value: unknown): Terminal {
  return success(value === undefined ? "" : JSON.stringify(value) + "\n");
}

export function command<T extends object>(work: (input: T) => Promise<unknown>) {
  return terminal<T>(async input => json(await work(input)));
}
