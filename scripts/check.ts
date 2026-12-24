import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { developmentPlugins, readPluginPreparation, root } from "./dev-plugins.ts";

function main(): number {
  const { values } = parseArgs({ options: {
    plugin: { type: "string", multiple: true },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) {
    console.log("bun run check [--plugin <名称> ...]：检查主线及指定插件的类型和指定插件依赖。");
    return 0;
  }
  const names = values.plugin ?? [];
  const { optional, selected } = developmentPlugins(names);
  let missing = false;
  for (const name of new Set(names)) {
    const directory = join(root, "plugins", name);
    for (const dependency of readPluginPreparation(directory).requiredDependencies) {
      if (!existsSync(join(directory, "node_modules", dependency, "package.json"))) {
        console.error(`插件 ${name} 本地缺少依赖 ${dependency}；请先运行 bun run setup:plugin ${name}。`);
        missing = true;
      }
    }
  }
  if (missing) return 1;
  // TS 7 的原生编译器不提供旧版编译器 API。配置放在独立临时目录，绝不改写共享配置。
  const temporary = mkdtempSync(join(tmpdir(), "just-run-check-"));
  try {
    const excluded = optional.filter(name => !selected.includes(name));
    const path = join(temporary, "tsconfig.json");
    writeFileSync(path, JSON.stringify({
      extends: join(root, "tsconfig.json"),
      compilerOptions: { typeRoots: [join(root, "node_modules/@types")] },
      // include 继承根配置；exclude 的相对路径则会以临时目录为基准。
      exclude: [
        ...["node_modules", "bower_components", "jspm_packages", ".local", "dist"].map(name => join(root, "**", name)),
        ...excluded.map(name => join(root, "plugins", name)),
      ],
    }));
    const result = spawnSync(process.execPath, [join(root, "node_modules/typescript/bin/tsc"), "-p", path], { cwd: root, stdio: "inherit" });
    if (result.error) throw result.error;
    return result.status === 0 ? 0 : 1;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
