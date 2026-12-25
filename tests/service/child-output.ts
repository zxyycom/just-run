import { object } from "../../packages/runtime/core/model.ts";

// execFile 失败时错误对象也会携带两条输出流，须在交给断言或运行器之前检查。
export async function checkedOutput(task: Promise<{ stdout: string; stderr: string }>, ...tokens: string[]) {
  function check(value: unknown) {
    if (!object(value)) return;
    for (const text of [value.stdout, value.stderr, value.message]) {
      if (typeof text === "string" && tokens.some(token => text.includes(token))) {
        throw new Error("子进程输出泄漏测试凭据");
      }
    }
  }
  const output = await task.catch((error: unknown) => {
    check(error);
    throw error;
  });
  check(output);
  return output;
}
