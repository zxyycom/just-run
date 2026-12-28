import { existsSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { developmentPlugins, readPluginPreparation, root } from "./dev-plugins.ts";

function main(): number {
  const { values } = parseArgs({ options: {
    plugin: { type: "string", multiple: true },
    "low-memory": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log("bun run check [--plugin <名称> ...] [--low-memory]：检查主线及指定插件的类型和指定插件依赖。");
    console.log("  --low-memory  单线程检查源码，不检查声明文件内部。");
    return 0;
  }
  const { requested, excluded } = developmentPlugins(values.plugin);
  let missing = false;
  for (const name of requested) {
    const directory = join(root, "plugins", name);
    for (const dependency of readPluginPreparation(directory).requiredDependencies) {
      if (!existsSync(join(directory, "node_modules", dependency, "package.json"))) {
        console.error(`插件 ${name} 本地缺少依赖 ${dependency}；请先运行 bun run setup:plugin ${name}。`);
        missing = true;
      }
    }
  }
  if (missing) return 1;
  // include 继承根配置；临时配置新增的路径需要显式指回仓库。
  using temporary = mkdtempDisposableSync(join(tmpdir(), "just-run-check-"));
  const path = join(temporary.path, "tsconfig.json");
  writeFileSync(path, JSON.stringify({
    extends: join(root, "tsconfig.json"),
    compilerOptions: { typeRoots: [join(root, "node_modules/@types")] },
    exclude: [
      join(root, "plugins/runtime/consumer"),
      ...["node_modules", "bower_components", "jspm_packages", ".local", "dist"].map(name => join(root, "**", name)),
      ...excluded.map(name => join(root, "plugins", name)),
    ],
  }));
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  const flags = values["low-memory"] ? ["--singleThreaded", "--skipLibCheck"] : [];
  const result = spawnSync(process.execPath, [tsc, "-p", path, ...flags], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.signal) throw new Error("类型检查被信号中止：" + result.signal);
  return result.status === 0 ? 0 : 1;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
