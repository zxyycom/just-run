import { randomUUID } from "node:crypto";
import { preflight } from "./bindings.ts";
import { loadConfig, readDocument } from "./config.ts";
import type { Dispatch, Invocation, Quotas } from "./model.ts";
import { expandRequest } from "./request.ts";
import { createRuntime } from "./runtime.ts";

const usage = `Just Run 本地运行
  node src/cli.ts run|preview --config <配置文件> <请求文件>
  node src/cli.ts run|preview --config <配置文件> <实例名> <字符串>

配置和请求均支持 YAML 或 JSON。仅使用受信的本地配置，例如：
  plugins: {count: ./count.mjs}
模块和 Schema 文件相对于配置文件解析。即使预检也会加载模块。
请求只能按实例名调用，如 run: {$count: hello}。快捷参数始终按字符串传入。
  node src/cli.ts preview --config local.yaml request.json
  node src/cli.ts run --config local.yaml count hello

配置可用 limits 定义共享额度，实例可用 uses 声明初始占用。
请求可在 run 或 tasks 同级指定 schedule，如 schedule: {limits: {gpu: 1}, priority: 2}。
preview 预检并输出任务数组，不调用插件的 key 或默认函数。
run 预检后在当前进程执行，输出结果数组。不支持 scheduler 或服务配置。`;

async function localDispatch(limits: Quotas) {
  const { createScheduler } = await import("./scheduler.ts");
  const scheduler = createScheduler(limits);

  // 单次命令没有调额入口。只比较单项与上限，其他项暂时占用的额度可以归还。
  function checkInitial({ id, action, binding, schedule }: Pick<Invocation, "id" | "action" | "binding" | "schedule">) {
    for (const [name, amount] of Object.entries(binding.uses ?? {})) {
      const batch = schedule.limits;
      const limit = batch && Object.hasOwn(batch, name) ? Math.min(limits[name], batch[name]) : limits[name];
      if (amount > limit) {
        throw new Error(id + " $" + action + "：初始额度不足，" + name + " 需要 " + amount + "，上限 " + limit);
      }
    }
  }

  return {
    ...scheduler,
    check(tasks, registry, batchId, schedule) {
      scheduler.check(tasks, registry, batchId, schedule);
      for (const { id, action } of tasks) {
        const binding = registry.get(action);
        if (binding) checkInitial({ id, action, binding, schedule });
      }
    },
    execute(info, start) {
      // 嵌套调用按需取值，未访问的分支不要求现在就能开始。
      if (info.path.length > 2) checkInitial(info);
      return scheduler.execute(info, start);
    },
  } satisfies Dispatch;
}

// 父项持有子项所需的额度时，单项都没超限，但进程可能只剩无法兑现的等待。
async function finish<T>(work: Promise<T>, dispatch?: Awaited<ReturnType<typeof localDispatch>>): Promise<T> {
  if (!dispatch) return work;
  const idle = Promise.withResolvers<never>();
  function beforeExit() {
    const blocked = dispatch?.inspect().find(item => item.reasons.length);
    if (!blocked) return idle.reject(new Error("本地执行未完成，已无可推进的工作"));
    const { name, used, amount, limit } = blocked.reasons[0];
    idle.reject(new Error(blocked.id + " $" + blocked.action + "：初始额度不足，" + name +
      " 需要 " + amount + "，已用 " + used + "，上限 " + limit + "，请检查父调用是否已让出额度"));
  }
  process.once("beforeExit", beforeExit);
  try {
    return await Promise.race([work, idle.promise]);
  } finally {
    process.off("beforeExit", beforeExit);
  }
}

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
  const { registry, limits } = await loadConfig(config);
  const { tasks, schedule } = expandRequest(request, registry);
  const managed = limits !== undefined || schedule !== undefined
    || [...registry.values()].some(binding => binding.uses !== undefined);
  const dispatch = managed ? await localDispatch(limits ?? {}) : undefined;
  const batchId = randomUUID();
  if (command === "preview") {
    preflight(tasks, registry);
    dispatch?.check(tasks, registry, batchId, schedule ?? {});
    console.log(JSON.stringify(tasks));
    return;
  }
  const work = createRuntime(registry, [], dispatch).run(tasks, batchId, undefined, schedule);
  console.log(JSON.stringify(await finish(work, dispatch)));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error("Just Run 失败：" + (error instanceof Error ? error.message : "未知错误"));
  process.exitCode = 1;
}
