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
  "plugins/{contracts,execution,schema}/**", "plugins/{actions,local}/**",
  "plugins/{dsl,paths}/**",
];
const projectInputs = [
  ...runtimeInputs, "plugins/{declarations,sources}/**", "plugins/manager/**",
  "plugins/runtime/**", "plugins/cli/**", "plugins/inputs/{invocation.ts,stream.ts,package.json}",
];
const installInputs = [...projectInputs, "plugins/{install,pnpm}/**", "jr.yaml"];
const hostInputs = ["plugins/service/**", "plugins/{events,time}/**"];
const domains = {
  execution: [
    ...projectInputs, "plugins/{inputs,events,time}/**", "plugins/service/state/blobs.ts",
    "examples/{local,shots}.yaml", "examples/plugins/**",
  ],
  projects: [
    ...installInputs, "plugins/inputs/**", "examples/command-tree/**",
    "plugins/settings/**", "plugins/extensions/{document-review,project-review,development-probes}/**",
    "plugins/build/{artifact,author,descriptions,imports,inputs,load-evidence,release}.ts",
    "plugins/service/state/{files,hosted-action}.ts",
    "requests/{docs,boundaries,measure-*}.yaml", "plugins/*/benchmarks/**",
    "scripts/setup-development.ts", "scripts/docs.ts", "tests/support/{help,workspace}.ts",
  ],
  hosting: [
    ...hostInputs, ...installInputs,
    "tests/support/{host,trace,workspace}.ts", "tests/support/{host-job,service}.mjs",
  ],
  relations: [...runtimeInputs, ...hostInputs, "tests/support/{trace,workspace}.ts"],
  scheduling: [...runtimeInputs, ...hostInputs, "plugins/{declarations,sources}/**", "tests/support/{host,workspace}.ts"],
  service: [...projectInputs, ...hostInputs, "plugins/inputs/**"],
  installation: [
    ...installInputs, "plugins/{capabilities,settings}/**", "plugins/{build,distribution}/jr.yaml",
    "plugins/build/{author,inputs}.ts",
    "plugins/delivery/{archive,install,managed,site,targets}.ts", "tests/support/{delivery,workspace}.ts",
  ],
  distribution: [
    ...installInputs, "plugins/build/**", "requests/release.yaml", "scripts/release.ts",
    "plugins/{settings,delivery,distribution}/**", "scripts/{resources,tool-actions,pack-library,pack-settings}.ts",
    "scripts/{prepare-node-project,node-modules,guides}.ts",
    "plugins/client-{python,rust}/**", "tests/support/{client-packages,delivery,workspace}.ts",
  ],
  integrations: [
    ...installInputs, "plugins/inputs/**",
    "plugins/extensions/{image-kit,video-kit,audio-kit,plot-kit,pick-board,object-store}/**", "plugins/{native-process,settings}/**",
    "plugins/build/{compile,composition,library,module-entries}.ts", "scripts/pack-{library,settings}.ts", "plugins/extensions/metrics/**",
    "scripts/sync-media-python.ts",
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
        const messages = changes?.ok
          ? excluded.filter(name => changes.files.some(({ path }) =>
            path === `plugins/${name}` || path.startsWith(`plugins/${name}/`))).map(name =>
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
      "low-memory": { type: "boolean" },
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
  const { scope = [], all: runAll, "low-memory": lowMemory, help } = options;
  const names = Object.keys(domains);
  if (help) {
    console.log("bun run gate：检查类型、文档链接和锚点，按最近一次提交和工作区变化选择领域测试。");
    console.log("  --scope <领域>  追加指定领域，可重复。可用领域：" + names.join("、"));
    console.log("  --all           运行主线全部常规测试，与 --scope 二选一。专项验收和性能测量另跑。");
    console.log("  --plugin <名称>  追加验证独立插件，可重复；不安装依赖。");
    console.log("  --low-memory    串行执行检查和测试文件，单线程检查源码，不检查声明文件内部。");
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
  if (lowMemory) console.log("低内存模式：串行执行，类型检查跳过声明文件内部。");
  const checks = [
    command("typecheck", ["scripts/check.ts", ...(lowMemory ? ["--low-memory"] : []),
      ...pluginSet.requested.flatMap(name => ["--plugin", name])]),
    documentationLinks,
  ];
  const shared = [
    "scripts/gate.ts", "scripts/check.ts", "scripts/dev-plugins.ts", "scripts/dev-plugins.json", "package.json", "pnpm-lock.yaml", "tsconfig.json",
    "vendor/scheduler-core", "vendor/scheduler-core/**",
    "plugins/launcher/**", "skills/just-run/**", "tests/support/launcher.ts",
  ];
  const regions: Record<string, ProjectChangeFlagRegion> = {};
  const testArgs = ["--test", "--test-concurrency=" + (lowMemory ? 1 : 2)];
  for (const [name, inputs] of Object.entries(domains)) {
    const paths = suites.get(name);
    if (!paths?.length) {
      console.error("领域没有测试文件：" + name);
      return 1;
    }
    regions[name] = { patterns: [...shared, ...inputs, `tests/${name}/**`, "!tests/**/*.integration.ts"] };
    const when = any("all", "scope:" + name, all("fast", changeFlag(name)));
    checks.push(command(name, [...testArgs, ...paths], when));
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
      ...testArgs, ...paths.map(path => `plugins/${name}/${path}`),
    ]));
  }
  regions[pluginNotice] = { patterns: ["plugins/**"] };
  const flags = runAll ? ["all"] : ["fast", ...scope.map(name => "scope:" + name)];
  const result = await run(defineConfig({
    ...(lowMemory && { scheduler: { maxParallel: 1 } }),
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
