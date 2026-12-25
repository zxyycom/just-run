// 仅 YAML 命令可选择接管终端。普通组合返回的对象继续按 JSON 输出。
export function terminalMode(value: unknown, file: string, at: string) {
  if (value === undefined) return false;
  if (value !== "terminal" || !/\.ya?ml$/i.test(file)) throw new Error(at + "：output: terminal 只适用于 YAML 命令");
  return true;
}

// 构建器把这个自足函数写入单文件命令，保持源码和分发入口的校验、输出一致。
export function writeTerminal(value: unknown) {
  if (value === null || typeof value !== "object" ||
      !("stdout" in value) || typeof value.stdout !== "string" ||
      !("stderr" in value) || typeof value.stderr !== "string" ||
      !("exitCode" in value) || typeof value.exitCode !== "number" ||
      !Number.isInteger(value.exitCode) || value.exitCode < 0 || value.exitCode > 255) {
    throw new Error("终端结果需要 stdout、stderr 字符串和 0 到 255 的整数 exitCode");
  }
  process.stdout.write(value.stdout);
  process.stderr.write(value.stderr);
  process.exitCode = value.exitCode;
}
