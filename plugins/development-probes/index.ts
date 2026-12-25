import { mkdir, mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type Workspace = { directory: string; env: Record<string, string> };

// 系统临时目录由 Node 选择；调用方自行决定子进程应继承哪些其他变量。
export async function withWorkspace<T>(run: (workspace: Workspace) => Promise<T>): Promise<T> {
  await using tempDirectory = await mkdtempDisposable(resolve(tmpdir(), "jr-probe-"));
  const directory = tempDirectory.path;
  const home = join(directory, "home");
  const temp = join(directory, "tmp");
  await mkdir(home);
  await mkdir(temp);
  const env = {
    HOME: home, USERPROFILE: home, JR_HOME: join(directory, "jr-home"),
    TMP: temp, TEMP: temp, TMPDIR: temp,
  };
  return await run({ directory, env });
}

export async function measureRuns(iterations: number, run: (input: { index: number }) => Promise<unknown>) {
  if (!Number.isSafeInteger(iterations) || iterations < 1) throw new Error("iterations：需要正安全整数");
  let totalMs = 0;
  let minMs = Infinity;
  let maxMs = 0;
  for (let index = 0; index < iterations; index++) {
    const start = performance.now();
    await run({ index });
    const elapsed = performance.now() - start;
    totalMs += elapsed;
    minMs = Math.min(minMs, elapsed);
    maxMs = Math.max(maxMs, elapsed);
  }
  return { iterations, totalMs, minMs, maxMs, meanMs: totalMs / iterations };
}

type CallbackContext = {
  call(expression: unknown, input: unknown): Promise<unknown>;
};

export function workspace(input: { run: unknown }, ctx: CallbackContext) {
  return withWorkspace(value => ctx.call(input.run, value));
}

export function measure(input: { runs: unknown[] }, ctx: CallbackContext) {
  const { runs } = input;
  if (!Array.isArray(runs) || !runs.length) throw new Error("runs：需要非空回调数组");
  return measureRuns(runs.length, value => ctx.call(runs[value.index], value));
}
