import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import type { Plugin } from "@just-run/contracts";
import { isStringArray } from "@just-run/contracts/values";

const nativeExit = Symbol.for("just-run.native-exit");

// 原生程序可以在非零退出时仍返回结构化诊断。退出策略由调用入口决定。
export class NativeExit extends Error {
  readonly [nativeExit] = true;
  readonly exitCode: number;
  readonly output?: unknown;

  constructor(action: string, code: number, output?: unknown) {
    super("$" + action + "：原生命令退出码 " + code);
    this.exitCode = code;
    this.output = output;
  }
}

export function nativePlugin(file: string, spec: Record<string, unknown>): Plugin {
  const { native, args = [] } = spec;
  if (typeof native !== "string" || !native.trim() || !isStringArray(args)) {
    throw new Error(file + "：native 需要命令或文件路径，args 需要字符串数组");
  }
  const command = /[/\\]/.test(native) ? resolve(dirname(file), native) : native;
  return {
    default(input, ctx) {
      if (!isStringArray(input)) {
        throw new Error("$" + ctx.action + "：原生命令需要字符串参数数组");
      }
      return new Promise((accept, reject) => {
        execFile(command, [...args, ...input], { signal: ctx.signal, windowsHide: true, encoding: "utf8" },
          (error, stdout, stderr) => {
            if (stderr) process.stderr.write(stderr);
            const code = error?.code;
            if (error && typeof code !== "number") {
              return reject(new Error("$" + ctx.action + "：原生命令失败：" + (code ?? error.signal ?? "无法启动")));
            }
            let output: unknown;
            try {
              output = JSON.parse(stdout);
            } catch {
              if (!error) return reject(new Error("$" + ctx.action + "：原生命令的标准输出应为 JSON"));
            }
            if (typeof code === "number") return reject(new NativeExit(ctx.action, code, output));
            accept(output);
          });
      });
    },
  };
}
