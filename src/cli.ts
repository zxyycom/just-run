import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { preflight } from "./bindings.ts";
import { authorCommand } from "./build.ts";
import { connect, endpoint, validId } from "./client.ts";
import { loadConfig, readDocument } from "./config.ts";
import { globalProjects, manageProject } from "./install.ts";
import { object, type Dispatch, type Invocation, type Json, type Quotas } from "./model.ts";
import { NativeExit } from "./native.ts";
import { findProject, listProject, loadProject, runComposition } from "./project.ts";
import { expandRequest, parseRequest } from "./request.ts";
import { createRuntime } from "./runtime.ts";
import { writeTerminal } from "./terminal.ts";

const usage = `Just Run 项目（源码运行时用 node src/cli.ts 代替 jr）
  jr install                         按项目锁安装依赖
  jr install . [--link]              构建并安装受信作者目录（也可传 ./目录），换版后重装
  jr install <名称> [--source <源名>] [--link]
                                     按 JR_HOME/sources.yaml 的顺序或指定源安装
                                     未配置时依次查 JR_HOME/sources/{local,official}/<名称>/jr.yaml
  jr install <发行描述> [--link]     注册本机项目，可显式链接独立命令
  jr update [依赖别名]               从已选源更新当前项目依赖
  jr update --global [项目名]        从已选源更新本机项目
  jr link|unlink <命令>              管理独立命令链接
  jr plugin list [--version <别名@版本>]
  jr plugin info <名称> [--version <别名@版本>]
  jr build [输出目录] | publish [制品目录] [发行目录]
  jr [--version <别名@版本>] <命令> [参数...]
  --version 仅在当前项目内临时选版；只有一个项目依赖时可省略别名。

接入自己的工具：在 jr.yaml 写 exports: {cli: {greet: ./main.mjs}}，运行 jr greet hello。
公开普通函数：exports: {actions: {sum: ./math.mjs#add}}，请求写 run: {$sum: {a: 7, b: 2}}。

Just Run 本地运行（默认使用最近的 jr.yaml）
  jr run|preview [--config <配置文件> | --version <别名@版本>] <请求文件>
  jr run|preview [--config <配置文件> | --version <别名@版本>] <实例名> <字符串>

配置和请求均支持 YAML 或 JSON。仅使用受信的本地配置，例如：
  plugins: {count: ./count.mjs}
模块和 Schema 文件相对于配置文件解析。即使预检也会加载模块。
请求只能按实例名调用，如 run: {$count: hello}。快捷参数始终按字符串传入。
  node src/cli.ts preview --config local.yaml request.json
  node src/cli.ts run --config local.yaml count hello

配置可用 limits 定义共享额度，实例可用 uses 声明初始占用。
请求可在 run 或 tasks 同级指定 schedule，如 schedule: {limits: {gpu: 1}, priority: 2}。
preview 预检并输出任务数组，不调用插件的 key 或默认函数。
run 在当前进程执行，输出结果数组。指定常驻调度器请用 submit。

Just Run 托管（node src/cli.ts <命令>）
  serve <受信服务配置>
  submit [--id <提交号>] [--inputs] <请求文件> | <实例名> <字符串>
  status|wait <提交号>      list [offset [limit]]      health
  pause|resume|stop|rerun|cleanup <提交号> [项名]
  fetch <SHA-256> <新文件路径>
  manage <预设动作名> [JSON输入]    shutdown

连接选项：--connect <地址> 或 --config <服务配置> [--start]，可加 --token-env <环境变量名>。
省略时仅连接 127.0.0.1:7310。--start 只在确认拒绝连接后按受信配置启动。
--inputs 授权读取请求文件相对路径的本机素材并补传；未提供解析器的库 ID 会拒绝。
wait 查询至结束、暂停或受理不明；fetch 按结果摘要下载，拒绝覆盖。
示例：node src/cli.ts manage --connect 127.0.0.1:7310 set-limit '{"name":"cpu","value":2}'`;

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

function requireProject(file: string | undefined) {
  if (!file) throw new Error("找不到 jr.yaml，请在项目目录中运行");
  return file;
}

async function local(command: "preview" | "run", args: string[]) {
  // 只解析目标前的选项，保留 "-1"、"--help" 等快捷输入的原文。
  const flag = args[0];
  const option = flag === "--config" || flag === "--version";
  const [target, input, extra] = args.slice(option ? 2 : 0);
  if (!target || target.startsWith("-") || extra !== undefined || (option && !args[1])) {
    throw new Error("命令或参数不正确。\n" + usage);
  }
  const request = input === undefined ? await readDocument(target) : { run: { ["$" + target]: input } };
  const { registry, limits } = flag === "--config"
    ? await loadConfig(args[1])
    : await loadProject(requireProject(await findProject()), { version: flag === "--version" ? args[1] : undefined });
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

async function launch(config: string) {
  const { serve } = await import("./server.ts");
  try {
    const service = await serve(config);
    const close = () => service.close().catch(() => {
      console.error("Just Run 关闭失败，请检查状态文件");
      process.exitCode = 1;
    });
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
    if (process.send) process.send("ready");
    else console.log(JSON.stringify({ instance: service.instance, started: true }));
  } catch (error) {
    if (!object(error) || error.code !== "EADDRINUSE") throw error;
    if (process.send) process.send("occupied");
    else console.log(JSON.stringify({ ...(await connect({ config })).health, started: false }));
  }
}

async function managed(command: string, args: string[]) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      connect: { type: "string" }, config: { type: "string" }, start: { type: "boolean" },
      "token-env": { type: "string" }, id: { type: "string" }, inputs: { type: "boolean" },
    },
  });
  const [target, input] = positionals;
  const options = {
    connect: values.connect, config: values.config, start: values.start, tokenEnv: values["token-env"],
  };
  const count = (min: number, max = min) => {
    if (positionals.length < min || positionals.length > max) throw new Error("参数数量不正确。\n" + usage);
  };
  if (command !== "submit" && (values.id !== undefined || values.inputs)) throw new Error("--id、--inputs 仅用于 submit");
  switch (command) {
    case "submit": {
      count(1, 2);
      const id = values.id ?? randomUUID();
      if (!validId(id)) throw new Error("无效的提交号");
      let request: Json = input === undefined ? await readDocument(target) : { run: { ["$" + target]: input } };
      const base = input === undefined ? dirname(resolve(target)) : process.cwd();
      if (object(request) && "scheduler" in request) {
        const { scheduler, ...business } = request;
        if (!object(scheduler) || Object.keys(scheduler).length !== 1) throw new Error("scheduler 需要 config 或 connect");
        // 请求文件不能自己授权加载受信配置，也不能把本机素材或授权转发到另一地址。
        if (typeof scheduler.config === "string") {
          if (!options.config || resolve(options.config) !== resolve(base, scheduler.config)) {
            throw new Error("scheduler.config 必须与显式授权的 --config 一致");
          }
        } else if (typeof scheduler.connect === "string") {
          if (options.config || (!options.connect && (options.tokenEnv || values.inputs)) ||
              (options.connect && endpoint(options.connect).origin !== endpoint(scheduler.connect).origin)) {
            throw new Error("请用 --connect 明确指定同一个入口");
          }
          options.connect = scheduler.connect;
        } else throw new Error("scheduler 需要 config 或 connect");
        request = business;
      }
      return (await connect(options)).submit(id, request, values.inputs ? base : undefined);
    }
    case "health": case "shutdown": {
      count(0);
      const client = await connect(options);
      return command === "health" ? client.health : client.shutdown();
    }
    case "status": case "wait": {
      count(1);
      const client = await connect(options);
      return command === "status" ? client.query(target) : client.wait(target);
    }
    case "pause": case "resume": case "stop": case "rerun": case "cleanup":
      count(1, 2);
      return (await connect(options)).control(target, command, input);
    case "list":
      count(0, 2);
      return (await connect(options)).list(Number(target ?? 0), Number(input ?? 50));
    case "manage": {
      count(1, 2);
      const params = input === undefined ? {} : parseRequest(input, "json");
      return (await connect(options)).manage(target, params);
    }
    case "fetch":
      count(2);
      return (await connect(options)).download(target, input);
    default: throw new Error("命令不正确。\n" + usage);
  }
}

const management = ["install", "update", "link", "unlink"];
const hosting = [
  "submit", "health", "shutdown", "status", "wait", "pause", "resume", "stop", "rerun", "cleanup", "list", "manage", "fetch",
];

async function discover(file?: string, version?: string) {
  if (version !== undefined) return listProject(requireProject(file), version);
  const local = file ? await listProject(file) : [];
  const globals = (await Promise.all((await globalProjects()).map(path => listProject(path)))).flat();
  const commands = new Set(local.filter(entry => entry.kind === "cli").map(entry => entry.name));
  return [...local, ...globals.filter(item => item.kind === "cli" && !commands.has(item.name))];
}

async function projectCommand(command: string, args: string[]) {
  const file = await findProject();
  if (management.includes(command)) return manageProject(command, args, file);
  if (command === "build" || command === "publish") return authorCommand(requireProject(file), command, args);
  if (command === "plugin") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { version: { type: "string" } } });
    const [operation, name] = positionals;
    const list = operation === "list" && positionals.length === 1;
    if (!list && (operation !== "info" || positionals.length !== 2)) {
      throw new Error("请使用 jr plugin list 或 jr plugin info <名称>");
    }
    const entries = await discover(file, values.version);
    const data = entries.map(({ entry, manifest, ...info }) => ({
      ...info,
      example: info.example ?? (info.kind === "cli" ? "jr " + info.name + " --help" : "run: {$" + info.name + ": hello}"),
    }));
    if (list) return data;
    const item = data.find(entry => entry.name === name);
    if (!item) throw new Error("找不到公开入口：" + name);
    return item;
  }
  let selection: string | undefined;
  if (command === "--version") {
    [selection, command, ...args] = args;
    if (!selection || !command) throw new Error("用法：jr --version 别名@版本 <项目命令> [参数...]");
  }
  const entries = await discover(file, selection);
  const cli = entries.find(entry => entry.kind === "cli" && entry.name === command);
  if (!cli && file && !selection) return authorCommand(file, command, args);
  if (cli?.kind !== "cli") throw new Error("找不到公开命令：" + command);
  if (/\.ya?ml$/i.test(cli.entry)) {
    // 临时选版只属于发起命令的项目，依赖自己的命令仍按其清单选版。
    const { registry } = await loadProject(cli.manifest, { version: cli.manifest === file ? selection : undefined });
    const result = await runComposition(cli.entry, args, registry);
    if (cli.terminal) return writeTerminal(result);
    return result;
  }
  const child = spawn(process.execPath, [cli.entry, ...args], { stdio: "inherit", windowsHide: true });
  process.exitCode = await new Promise<number>((accept, reject) => {
    child.once("error", reject);
    child.once("exit", code => accept(code ?? 1));
  });
}

try {
  const [command, ...args] = process.argv.slice(2);
  const builtIn = [...management, ...hosting, "plugin", "serve", "run", "preview", "build", "publish"];
  if (!command || ["--help", "-h"].includes(command) ||
      (builtIn.includes(command) && args.length === 1 && ["--help", "-h"].includes(args[0]))) {
    console.log(usage);
  } else if (command === "run" || command === "preview") {
    await local(command, args);
  } else if (command === "serve") {
    if (args.length !== 1) throw new Error("serve 需要一份受信配置");
    await launch(args[0]);
  } else {
    const result = hosting.includes(command) ? await managed(command, args) : await projectCommand(command, args);
    if (result !== undefined) console.log(JSON.stringify(result));
  }
} catch (error) {
  const message = "Just Run 失败：" + (error instanceof Error ? error.message : "未知错误");
  if (process.send) process.send({ error: message });
  else if (error instanceof NativeExit && error.output !== undefined) console.error(JSON.stringify(error.output));
  else console.error(message);
  process.exitCode = error instanceof NativeExit ? error.exitCode : 1;
}
