import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  all, any, changeFlag, collectProjectFiles, commandCheck, defineCheck, defineConfig, defineContextCallback, run,
  type CheckFlagCondition, type ProjectChangeFlagRegion,
} from "@zxyycom/vibe-check";
import { documentationLinks } from "./docs.ts";
import { developmentPlugins, root as projectRoot } from "./dev-plugins.ts";

// 按测试实际覆盖的行为选领域，单纯经由同一入口导入不表示要跑所有领域。
const runtimeInputs = [
  "src/{bindings,config,depth,model,request,resource-policy,runtime}.ts",
  "plugins/{dsl,schema}/**", "plugins/yaml.ts",
];
const projectInputs = [
  ...runtimeInputs, "src/{entrypoints,environment,manifest,project*,scheduler,structured}.ts",
  "packages/runtime/**", "plugins/cli/**",
];
const installInputs = [
  "src/{artifact-store,cli,command-selection,descriptions,discovery,install*,package-name,package-project,pnpm*,terminal}.ts",
  "plugins/just-run/**", "jr.yaml",
];
const hostInputs = [
  ...runtimeInputs, "src/{attachments,catalog,faults,host*,relations,scheduler,store*,trigger-rules}.ts",
  "plugins/{events,time}/**",
];
const domains = {
  execution: [
    ...projectInputs, "src/{blobs,input-source,inputs,relations}.ts", "plugins/{events,just-run,time}/**",
    "examples/{local,shots}.yaml", "examples/plugins/**",
  ],
  projects: [
    ...projectInputs, ...installInputs, "src/input-source.ts", "examples/command-tree/**",
    "plugins/settings/**", "plugins/declarations/settings.ts",
    "scripts/setup-development.ts", "scripts/docs.ts", "tests/support/{help,workspace}.ts",
  ],
  hosting: [
    ...hostInputs, ...installInputs, "src/{instances,manifest,project*,structured}.ts", "packages/runtime/**",
    "tests/support/{host,trace,workspace}.ts", "tests/support/{host-job,service}.mjs",
  ],
  relations: [...hostInputs, "src/entrypoints.ts", "tests/support/{trace,workspace}.ts"],
  scheduling: [...hostInputs, "src/{manifest,project*}.ts", "tests/support/{host,workspace}.ts"],
  service: [...projectInputs, "src/{client,install-release,server,service-entry}.ts", "plugins/{events,time}/**"],
  installation: [
    ...projectInputs, ...installInputs, "src/{blobs,setup}.ts", "plugins/build/jr.yaml", "plugins/declarations/**",
    "plugins/delivery/{archive,install,managed,site,targets}.ts",
    "tests/support/workspace.ts",
  ],
  distribution: [
    ...runtimeInputs, "src/{artifact-store,blobs,command-selection,descriptions,install*,manifest,package-*,pnpm*,project,structured}.ts",
    "src/build.ts", "plugins/build/**", "plugins/cli/mounts.ts", "requests/release.yaml", "scripts/release.ts",
    "plugins/declarations/**", "plugins/settings/**",
    "plugins/delivery/**", "scripts/{resources,tool-actions,pack-settings}.ts", "packages/settings/**", "tests/support/workspace.ts",
  ],
  integrations: [
    ...runtimeInputs, ...installInputs,
    "src/{blobs,entrypoints,environment,input-source,manifest,native,project*,structured}.ts",
    "plugins/{cli,image-kit,video-kit,audio-kit,plot-kit,pick-board,native-process,object-store,settings}/**",
    "plugins/build/{compile,composition,start}.ts", "scripts/pack-settings.ts", "packages/{metrics,settings}/**",
  ],
};

function command(checkId: string, args: string[], when?: CheckFlagCondition) {
  return commandCheck({
    checkId, displayName: checkId, executable: process.execPath, arguments: args,
    environment: { mode: "inherit" }, timeoutMs: 120_000, outputByteLimit: 4 * 1024 * 1024,
    ...(when ? { enabledByFlags: { when } } : {}),
  });
}

const pluginNotice = "optional-plugin-changes";

function skippedPluginNotice(excluded: string[]) {
  return defineCheck({
    checkId: pluginNotice,
    displayName: "清单外插件补验提示",
    enabledByFlags: { when: changeFlag(pluginNotice) },
    execute: defineContextCallback("check.execute", {
      contextNeeds: ["project"],
      callback: (_, { project: { changes } }) => {
        const changed = new Set<string>();
        if (changes?.ok) {
          for (const { path } of changes.files) {
            if (path.startsWith("plugins/")) changed.add(path.split("/")[1]);
          }
        }
        const messages = changes?.ok
          ? excluded.filter(name => changed.has(name)).map(name =>
            `清单外插件 ${name} 有改动，尚未验证；补验：bun run gate --plugin ${name}`)
          : [`无法比较 Git 变更；未检查的清单外插件：${excluded.join("、")}。按需使用 bun run gate --plugin <名称> 补验。`];
        return { status: "passed", data: {}, messages: messages.map(message => ({
          level: "warning", code: pluginNotice, message,
        })) };
      },
    }),
  });
}

function parseOptions() {
  return parseArgs({
    options: {
      scope: { type: "string", multiple: true },
      plugin: { type: "string", multiple: true },
      all: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  }).values;
}

async function main() {
  let options;
  try {
    options = parseOptions();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    console.error(error.message);
    console.error("用 bun run gate --help 查看参数和可选领域。");
    return 2;
  }
  const { scope = [], all: runAll, help } = options;
  const names = Object.keys(domains);
  if (help) {
    console.log("bun run gate：检查类型、文档链接和锚点，按最近一次提交和工作区变化选择领域测试。");
    console.log("  --scope <领域>  追加指定领域，可重复。可用领域：" + names.join("、"));
    console.log("  --all           运行主线全部常规测试，与 --scope 二选一。专项验收和性能测量另跑。");
    console.log("  --plugin <名称>  追加验证独立插件，可重复；不安装依赖。");
    console.log("bun run docs [文件…]：审阅全仓结构和篇幅，或定位指定文件的长行与长段落，仅作提示。");
    return 0;
  }
  if (runAll && scope.length) {
    console.error("--all 与 --scope 请二选一。");
    return 2;
  }
  for (const name of scope) {
    if (!names.includes(name)) {
      console.error("未知检查范围：" + name + "。可用范围：" + names.join("、"));
      return 2;
    }
  }

  let pluginSet;
  try {
    pluginSet = developmentPlugins(options.plugin);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 2;
  }
  const files = collectProjectFiles({
    projectRoot,
    // 领域内的嵌套目录即使叫 build 等名字，也要收集其中的常规测试。
    selection: { patterns: ["tests/**/*.test.ts", "!tests/**/node_modules/**"], useDefaultExcludes: false },
  });
  const suites = Map.groupBy(files, file => file.split("/")[1]);
  for (const [name, paths] of suites) {
    if (!names.includes(name)) {
      console.error("测试未归入门禁领域：" + paths[0] + "。请使用已有领域或在 scripts/gate.ts 声明新领域。");
      return 1;
    }
  }
  const checks = [
    command("typecheck", ["scripts/check.ts", ...pluginSet.requested.flatMap(name => ["--plugin", name])]),
    documentationLinks,
  ];
  const shared = [
    "scripts/gate.ts", "scripts/check.ts", "scripts/dev-plugins.ts", "scripts/dev-plugins.json", "package.json", "pnpm-lock.yaml", "tsconfig.json",
    "vendor/scheduler-core", "vendor/scheduler-core/**",
  ];
  const regions: Record<string, ProjectChangeFlagRegion> = {};
  for (const [name, inputs] of Object.entries(domains)) {
    const paths = suites.get(name);
    if (!paths?.length) {
      console.error("领域没有测试文件：" + name);
      return 1;
    }
    regions[name] = { patterns: [...shared, ...inputs, `tests/${name}/**`, "!tests/**/*.integration.ts"] };
    const when = any("all", "scope:" + name, all("fast", changeFlag(name)));
    // vibe-check 同时调度多个领域，限制每个 Node 运行器再派生的进程数。
    checks.push(command(name, ["--test", "--test-concurrency=2", ...paths], when));
  }
  for (const name of pluginSet.requested) {
    const paths = collectProjectFiles({
      projectRoot: join(projectRoot, "plugins", name),
      selection: {
        patterns: ["**/*.test.{ts,mjs}", "!**/{node_modules,.local,dist}/**"],
        useDefaultExcludes: false,
      },
    });
    console.log(`插件 ${name}：找到 ${paths.length} 个 Node 测试文件。`);
    if (paths.length) checks.push(command(`plugin:${name}`, [
      "--test", "--test-concurrency=2", ...paths.map(path => `plugins/${name}/${path}`),
    ]));
  }
  regions[pluginNotice] = { patterns: ["plugins/**"] };
  const flags = runAll ? ["all"] : ["fast", ...scope.map(name => "scope:" + name)];
  const result = await run(defineConfig({
    changes: { source: { compareWith: "HEAD~1" }, flags: regions },
    checks: pluginSet.excluded.length ? [...checks, skippedPluginNotice(pluginSet.excluded)] : checks,
    outputs: { machinePublication: { enabled: false } },
  }), { projectRoot, flags });
  if (result.kind === "completed") {
    if (result.aggregate === "passed") return 0;
    for (const { checkId, outcome } of result.snapshot.checks) {
      if (outcome.status !== "failed" && outcome.status !== "unavailable") continue;
      const options = checks.find(check => check.checkId === checkId)?.options;
      if (options && "arguments" in options) console.error("查看详情：node", ...options.arguments);
    }
  }
  if ("diagnostic" in result) console.error(result.diagnostic);
  return 1;
}

process.exitCode = await main();
