import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const src = new URL("../../../vendor/scheduler-core/src/", import.meta.url);
let instance = 0;

// 每次导入隔离整条依赖链；不切换子模块或覆盖源码。只有成本探针转换内存副本。
export async function loadCore(
  version: "219cf0d" | "working" = "219cf0d",
  transform?: (file: string, source: string) => string,
): Promise<typeof import("../../../vendor/scheduler-core/src/state.ts")> {
  const prefix = `registration-${++instance}:/`;
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(prefix) && specifier.startsWith("./")) {
        return { shortCircuit: true, url: new URL(specifier, context.parentURL).href };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (!url.startsWith(prefix)) return next(url, context);
      const file = url.slice(prefix.length);
      const source = version === "working" ? readFileSync(new URL(file, src), "utf8")
        : execFileSync("git", ["show", version + ":src/" + file], { cwd: src, encoding: "utf8" });
      return { shortCircuit: true, format: "module-typescript", source: transform?.(file, source) ?? source };
    },
  });
  try {
    return await import(prefix + "state.ts");
  } finally {
    hooks.deregister();
  }
}
