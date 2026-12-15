import { randomUUID } from "node:crypto";
import { preflight } from "./bindings.ts";
import { loadRegistry, readDocument } from "./config.ts";
import { expand } from "./request.ts";
import { createRuntime } from "./runtime.ts";

const usage = `Just Run 本地直调
  node src/cli.ts run|preview --config <配置文件> <请求文件>
  node src/cli.ts run|preview --config <配置文件> <实例名> <字符串>

配置和请求均支持 YAML 或 JSON。仅使用受信的本地配置，例如：
  plugins: {count: ./count.mjs}
模块和 Schema 文件相对于配置文件解析。即使预检也会加载模块。
请求只能按实例名调用，如 run: {$count: hello}。快捷参数始终按字符串传入。
  node src/cli.ts preview --config local.yaml request.json
  node src/cli.ts run --config local.yaml count hello

preview 预检并输出任务数组，不调用插件的 key 或默认函数。
run 预检后在当前进程执行，输出结果数组。不支持 scheduler、schedule 或服务配置。`;

async function main(args: string[]): Promise<void> {
  const [command, flag, config, target, input] = args;
  const local = command === "run" || command === "preview";
  const option = local ? flag : command;
  if ((option === "-h" || option === "--help") && args.length === (local ? 2 : 1)) {
    console.log(usage);
    return;
  }
  if (!local || flag !== "--config" || !config || !target || target.startsWith("-") || args.length > 5) {
    throw new Error("命令或参数不正确。\n" + usage);
  }
  const request = input === undefined ? await readDocument(target) : { run: { ["$" + target]: input } };
  const registry = await loadRegistry(config);
  const tasks = expand(request, registry);
  if (command === "preview") {
    preflight(tasks, registry);
    console.log(JSON.stringify(tasks));
    return;
  }
  const results = await createRuntime(registry).run(tasks, randomUUID());
  console.log(JSON.stringify(results));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error("Just Run 失败：" + (error instanceof Error ? error.message : "未知错误"));
  process.exitCode = 1;
}
