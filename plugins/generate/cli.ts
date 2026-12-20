import { hash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { launcher } from "../cli/invocation.ts";
import { readDocument } from "../../src/config.ts";
import { executeBatch } from "../../src/entrypoints.ts";
import { object, type Binding, type Context, type Schedule, type Task } from "../../src/model.ts";
import { rejectRelations } from "../../src/relations.ts";
import { expandRequest } from "../../src/request.ts";
import { openStore } from "../../src/store.ts";
import { taskId } from "./channel.ts";
import { loadProvider, validCount, validDigest, type Channel, type Order, type Output, type Plan, type Provider } from "./provider.ts";

type Item = Order & {
  id: string;
  profile: string;
  version: string;
  files: { path: string; sha256: string; bytes: number }[];
};

type Job = { profile: string; model: string; channel: Channel; plan: Plan };

const validId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,80}$/.test(id);
const validProfile = (name: unknown): name is string => typeof name === "string" && /^[\w-]+$/.test(name);

function receipt(items: Item[]) {
  const state = items.every(item => item.state === "completed") ? "completed"
    : items.some(item => item.state === "unknown") ? "unknown"
    : items.some(item => item.state === "running" || item.state === "queued") ? "running" : "failed";
  return { format: "just-run/media", state, items };
}

function readFileRecord(file: unknown): Item["files"][number] {
  if (!object(file) || typeof file.path !== "string" || !file.path
    || typeof file.bytes !== "number" || !Number.isSafeInteger(file.bytes) || file.bytes < 1
    || !validDigest(file.sha256)) throw new Error("回执文件记录无效");
  return { path: file.path, bytes: file.bytes, sha256: file.sha256 };
}

function readItems(value: unknown): Item[] {
  if (!object(value) || value.format !== "just-run/media" || !Array.isArray(value.items) || !value.items.length) {
    throw new Error("需要 Just Run 生成批次回执");
  }
  const ids = new Set<string>();
  const items = Array.from(value.items, (row: unknown, index): Item => {
    if (!object(row)) throw new Error("回执条目无效");
    const { id, profile, model, version, state, taskId: original, expected, reason, files } = row;
    if (!validId(id) || ids.has(id.toLowerCase()) || !validProfile(profile)
      || typeof model !== "string" || !model.trim() || !validDigest(version)
      || (state !== "completed" && state !== "failed" && state !== "queued" && state !== "running" && state !== "unknown")
      || (reason !== undefined && typeof reason !== "string") || !Array.isArray(files)
      || (original !== undefined && !taskId(original)) || (state === "running" && !original)
      || (state === "queued" && files.length > 0) || ((state === "queued" || state === "unknown") && original)
      || (expected !== undefined && (!validCount(expected) || files.length > expected))
      || (state === "completed" && (!files.length || expected !== undefined && files.length !== expected))) {
      throw new Error("回执 items[" + index + "] 身份、状态或交付数量无效");
    }
    ids.add(id.toLowerCase());
    return { id, profile, model, version, state, taskId: original, expected, reason, files: files.map(readFileRecord) };
  });
  if (value.state !== receipt(items).state) throw new Error("回执根状态与条目状态不一致，请核对原批次");
  return items;
}

async function saveOutput(dir: string, item: Item, i: number, output: Output) {
  const { data, extension } = await output.read();
  if (!(data instanceof Uint8Array) || !data.length || typeof extension !== "string" || !/^[a-zA-Z0-9_-]+$/.test(extension)) {
    throw new Error("输出文件无效");
  }
  const sha256 = hash("sha256", data);
  const path = join(dir, item.id + "-" + (i + 1) + "." + extension);
  const prior = item.files[i];
  if (prior && (prior.sha256 !== sha256 || prior.bytes !== data.length)) throw new Error("原单文件与回执不符");
  try {
    await writeFile(path, data, { flag: "wx", mode: 0o600, flush: true });
  } catch (error) {
    if (!object(error) || error.code !== "EEXIST") throw error;
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== data.length || hash("sha256", await readFile(path)) !== sha256) throw error;
  }
  item.files[i] = { path, sha256, bytes: data.length };
}

// 只有新批次有提交计划。停发不阻止已受理的原单查单、取件。
async function execute(
  ctx: Context, channel: Channel, item: Item, dir: string, save: () => Promise<void>, plan?: Plan,
) {
  let results: Output[] | undefined;
  if (plan) {
    if (item.state !== "queued" || item.taskId) throw new Error(item.id + "：拒绝重复提交");
    if (channel.dependencies.some(name => ctx.faults.stopped(name))) {
      item.state = "failed";
      item.reason = "站点或账户已停发，本项未提交";
      return save();
    }
    results = await plan.submit(ctx, item, save);
    await save();
  }
  if (!results) {
    if (item.state !== "running") return;
    if (!taskId(item.taskId)) throw new Error(item.id + "：没有可续查的原单");
    try {
      results = await channel.query(ctx, item);
    } catch {
      item.reason = "原单进度或结果未核实，请核对线路后按原单续查";
    }
    if (!results) return save();
  }
  if (!results.length || item.files.length > results.length || item.expected !== undefined && results.length !== item.expected) {
    item.reason = item.taskId ? "交付数量不符，请核对原单" : "同步交付数量不符，请先对账，不要重新提交";
    return save();
  }
  for (const [i, result] of results.entries()) {
    try {
      await saveOutput(dir, item, i, result);
    } catch {
      item.reason = item.taskId ? "取件或文件校验失败，请核对目录后按原单续查" : "同步取件或保存失败，请先对账，不要重新提交";
      return save();
    }
    if (i + 1 < results.length) await save();
  }
  item.state = "completed";
  delete item.reason;
  await save();
}

async function dispatch(file: string, provider: Provider, plans?: Map<string, Job>, schedule?: Schedule) {
  const store = await openStore(file);
  try {
    if (plans && store.saved !== undefined) throw new Error("批次回执已存在");
    const items: Item[] = plans ? Array.from(plans, ([id, { profile, model, channel, plan }]) => ({
      id, profile, model, version: channel.version, expected: plan.expected, state: "queued", files: [],
    })) : readItems(store.saved);
    const active = plans ? items : items.filter(item => item.state === "running");
    if (!active.length) throw new Error("没有可续查的原单；受理不明时请先对账，不要重新提交");

    const save = () => store.save(receipt(items));
    const tasks: Task[] = [];
    const registry = new Map<string, Binding>();
    const limits: Record<string, number> = Object.create(null);
    // 渠道抛错后，额度可能先于批次异常传递给下一项。归还前就关掉发单入口。
    let failure: { error: unknown } | undefined;
    for (const item of active) {
      const { id, profile } = item;
      const job = plans?.get(id);
      const channel = job?.channel ?? await provider.open(profile, item.model);
      if (channel.version !== item.version) throw new Error(id + "：线路或适配模块已改变，请使用对应版本续查");
      limits[profile] = schedule?.limits && Object.hasOwn(schedule.limits, profile) ? schedule.limits[profile] : 1;
      tasks.push({ id, action: id, sources: {}, input: null });
      registry.set(id, {
        version: item.version, uses: { [profile]: 1 },
        plugin: {
          async default(_, ctx) {
            if (failure) throw failure.error;
            try {
              await execute(ctx, channel, item, dirname(file), save, job?.plan);
              return item.state;
            } catch (error) {
              failure ??= { error };
              throw error;
            }
          },
        },
      });
    }
    if (plans) await save();
    await executeBatch({ registry, limits, request: { tasks, schedule } });
    const view = receipt(items);
    const ok = view.state === "completed";
    console.log(JSON.stringify({ ok, receipt: file, ...view }));
    if (!ok) process.exitCode = 1;
  } finally {
    await store.close();
  }
}

export async function run(args: string[], provider?: Provider) {
  const usage = launcher("generate") + " profiles | preview REQUEST | submit REQUEST --output 新目录 | status RECEIPT | resume RECEIPT";
  const { positionals, values } = parseArgs({
    args, allowPositionals: true, options: { output: { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) return console.log(usage);
  const [command, input] = positionals;
  if (command !== "submit" && values.output !== undefined) throw new Error(usage);
  if (command === "profiles" && positionals.length === 1) {
    const profiles = await (provider ?? await loadProvider()).profiles();
    return console.log(JSON.stringify({ ok: true, profiles }));
  }
  if (!input || positionals.length !== 2) throw new Error(usage);
  const source = resolve(input);
  if (command === "status" || command === "resume") {
    if (basename(source) !== "receipt.json") throw new Error(usage);
    if (!(await lstat(source)).isFile()) throw new Error("需要原批次的 receipt.json 文件");
    if (command === "resume") return dispatch(source, provider ?? await loadProvider());
    let saved: unknown;
    try {
      saved = JSON.parse(await readFile(source, "utf8"));
    } catch {
      throw new Error(source + "：无法读取回执，请检查权限和 JSON 格式");
    }
    return console.log(JSON.stringify({ ok: true, ...receipt(readItems(saved)) }));
  }
  if (command !== "preview" && command !== "submit") throw new Error(usage);
  const output = values.output?.trim() ? resolve(values.output) : undefined;
  if (command === "submit" && !output) throw new Error(usage);
  const { tasks, schedule } = expandRequest(await readDocument(source), new Map());
  rejectRelations(schedule, "generate " + command);
  const channels = provider ?? await loadProvider();
  const plans = new Map<string, Job>();
  const ids = new Set<string>();
  const profiles = new Set<string>();
  const rows = [];
  for (const { id, action: profile, input, sources } of tasks) {
    if (!validId(id) || ids.has(id.toLowerCase()) || !object(input)) throw new Error("生成项名称冲突或输入无效");
    ids.add(id.toLowerCase());
    const { model } = input;
    if (!validProfile(profile) || Object.hasOwn(input, "profile") || typeof model !== "string" || !model.trim()) {
      throw new Error(id + "：请在 run 中用 $实例名指定站点，并填写 model");
    }
    profiles.add(profile);
    const channel = await channels.open(profile, model);
    const { version } = channel;
    if (!validDigest(version)) throw new Error(id + "：线路版本摘要无效");
    const plan = await channel.plan(input, dirname(source), command === "preview");
    const { expected } = plan;
    if (expected !== undefined && !validCount(expected)) throw new Error(id + "：预期交付数量无效");
    if (command === "submit") plans.set(id, { profile, model, channel, plan });
    else rows.push({ ...plan.preview, id, profile, model, version, expected, sources });
  }
  for (const [name, n] of Object.entries(schedule?.limits ?? {})) {
    if (!n || !profiles.has(name)) throw new Error("额度须用本批站点名和正整数");
  }
  if (!output) return console.log(JSON.stringify({ ok: true, state: "preview", items: rows, schedule }));
  await mkdir(output, { mode: 0o700 });
  return dispatch(resolve(output, "receipt.json"), channels, plans, schedule);
}

export async function main(args: string[], provider?: Provider) {
  try {
    await run(args, provider);
  } catch (error) {
    const action = args[0];
    const target = ["profiles", "preview", "submit", "status", "resume"].includes(action) ? "generate " + action : "generate";
    const reason = error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError)
      ? error.message : "请检查命令参数和运行环境";
    console.error(target + " 失败：" + reason);
    process.exitCode = 1;
  }
}
