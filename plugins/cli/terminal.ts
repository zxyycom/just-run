import { record, success, type Terminal } from "./command.ts";

// 原生绑定可能来自另一个制品。只认它的显式标记，不用类名、消息或 exitCode 推断来源。
const nativeExit = Symbol.for("just-run.native-exit");

// 通用 CLI 会把抛出的异常转为退出码 1。先在 Just Run 边界保留原生诊断。
export function failed(error: unknown): Terminal {
  const message = "Just Run 失败：" + (error instanceof Error ? error.message : "未知错误");
  if (error instanceof Error && nativeExit in error && error[nativeExit] === true && record(error)) {
    const { exitCode, output } = error;
    if (typeof exitCode === "number" && Number.isInteger(exitCode) && exitCode > 0 && exitCode <= 255) {
      const detail = output === undefined ? message : JSON.stringify(output);
      return { stdout: "", stderr: detail + "\n", exitCode };
    }
  }
  return { stdout: "", stderr: message + "\n", exitCode: 1 };
}

export function terminal<T extends object>(work: (input: T) => Promise<Terminal>) {
  return async (input: T): Promise<Terminal> => {
    try {
      if (!record(input)) throw new Error("命令需要参数对象");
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
