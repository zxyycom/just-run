import { hash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createBlobs } from "../../src/blobs.ts";
import { object, type Context, type Json } from "../../src/model.ts";
import { taskId } from "./channel.ts";
import { loadProvider, localPath, validCount, validDigest, type Order, type Output, type Provider } from "./provider.ts";
import { content, type Content } from "./upload.ts";
import { reserve } from "./usage.ts";

type Collection = { refs: string[]; files: Content[] };

function storage() {
  const root = process.env.JR_GENERATE_ROOT;
  if (!root || !localPath(root)) throw new Error("JR_GENERATE_ROOT 须指向宿主本机的绝对目录");
  return createBlobs(root);
}

async function target(input: Json, provider: Provider | undefined) {
  if (!object(input) || typeof input.profile !== "string" || typeof input.model !== "string") {
    throw new Error("缺少生成站点或模型");
  }
  const { profile, model, ...params } = input;
  const blobs = storage();
  const channel = await (provider ?? await loadProvider()).open(profile, model);
  if (!validDigest(channel.version)) throw new Error("生成线路版本摘要无效");
  return { channel, params: { model, ...params }, blobs };
}

type Target = Awaited<ReturnType<typeof target>>;

const waiting = { inFlight: 1, notStarted: 1 };
const executing = { inFlight: 1 };

function identity(order?: Order) {
  return { ...(order?.attempt && { attempt: order.attempt }), ...(order?.taskId && { id: order.taskId }) };
}

function failed(ctx: Context, reason: string, order?: Order): never {
  ctx.report({ stage: "failed", reason, ...identity(order) });
  return ctx.fail(reason);
}

// 只保存稳定引用和已落盘的内容摘要。续取允许更换签名，但不能换原件或次序。
async function collect(ctx: Context, target: Target, order: Order, results: Output[], saved?: Collection) {
  const { blobs, channel: { version } } = target;
  const refs = results.map(result => result.ref);
  if (!refs.length || !refs.every(validDigest) || order.expected !== undefined && refs.length !== order.expected
    || saved && (saved.refs.length !== refs.length || saved.refs.some((ref, i) => ref !== refs[i]))) {
    throw new Error("原单交付数量或内容不符");
  }
  const files = saved?.files.slice() ?? [];
  async function save() {
    const progress = { stage: "collecting", ...identity(order) };
    ctx.report({ ...progress, count: refs.length, saved: files.length });
    await ctx.save({ ...progress, version, id: order.taskId ?? null, refs, files });
  }
  await save();
  ctx.setUsage({});
  for (const [i, result] of results.entries()) {
    ctx.signal.throwIfAborted();
    const prior = files[i];
    if (prior && await blobs.has(prior.sha256)) continue;
    const { data } = await result.read().catch(() => {
      ctx.signal.throwIfAborted();
      throw new Error("取件或文件校验失败，请核对原单");
    });
    if (!(data instanceof Uint8Array) || !data.byteLength) throw new Error("生成结果为空或格式无效，请核对原单");
    const sha256 = hash("sha256", data);
    if (prior && (prior.sha256 !== sha256 || prior.size !== data.byteLength)) throw new Error("原单文件与摘要不符");
    files[i] = await blobs.put(sha256, Readable.from([data]));
    await save();
  }
  return { files };
}

async function follow(ctx: Context, target: Target, order: Order, saved?: Collection, started = false) {
  const { channel } = target;
  const single = channel.dispatch?.mode === "single";
  async function running() {
    const progress = { stage: "running", ...identity(order), ...(single && { started }) };
    ctx.report(progress);
    await ctx.save({ ...progress, version: channel.version, expected: order.expected ?? null });
  }
  if (!saved) {
    await running();
    if (!single) ctx.setUsage({});
  }
  const onStart = single && !saved && !started ? async () => {
    if (started) return;
    started = true;
    await running();
    // 开跑证据先落盘。若在归还前关停，恢复按已保存的阶段校准。
    if (!ctx.setUsage(executing).ok) throw new Error("无法归还待开跑额度");
  } : undefined;
  const results = await channel.query(ctx, order, onStart).catch(() => {
    ctx.signal.throwIfAborted();
    throw new Error("无法核实原单进度，请按原站点和版本续查");
  });
  if (results) return collect(ctx, target, order, results, saved);
  if (order.state === "failed") return failed(ctx, "原单生成失败", order);
  throw new Error("原单进度未确认，请按原单续查");
}

// 停发只影响新提交，等候故障解除时不占额度。
async function acquire(ctx: Context, channel: Target["channel"], prior?: Record<string, Json>, prepared?: Json) {
  const preparing = { stage: "preparing", version: channel.version, ...(prepared !== undefined && { prepared }) } as const;
  const demand = prepared === undefined ? { submit: 1 } : waiting;
  const stopped = () => channel.dependencies.find(name => ctx.faults.stopped(name));
  for (;;) {
    ctx.signal.throwIfAborted();
    const blocked = stopped();
    if (blocked !== undefined && prior?.requestId === undefined) {
      ctx.setUsage({});
      await ctx.faults.wait(blocked, ctx.signal);
      continue;
    }
    await reserve(ctx, demand, preparing, prior);
    if (stopped() === undefined) return;
    // 先清掉获配编号，避免关停快照把已归还的目标当成可重放的获配。
    await ctx.save(preparing);
    ctx.setUsage({});
    prior = undefined;
  }
}

async function reconcile(ctx: Context, target: Target, order: Order) {
  const { dispatch, version } = target.channel;
  const progress = { stage: "unknown", ...identity(order) };
  ctx.report({ ...progress, reason: "受理不明，请按原尝试核对，禁止重发" });
  await ctx.save({ ...progress, version, expected: order.expected ?? null });
  if (dispatch?.mode !== "single") {
    ctx.setUsage({});
    throw new Error("生成受理或同步交付未确认，请对账，禁止重发");
  }
  if (!taskId(order.attempt)) throw new Error("缺少外发尝试身份，保留占用，禁止重发");
  const id = await dispatch.reconcile(order.attempt, ctx.signal);
  if (!taskId(id)) throw new Error("原单号无效，请对账，禁止重发");
  order.taskId = id;
  order.state = "running";
  return follow(ctx, target, order);
}

async function start(ctx: Context, target: Target, prior?: Record<string, Json>) {
  const { dispatch } = target.channel;
  try {
    return await submit(ctx, target, prior);
  } finally {
    // 发前核对之后，保存或跟踪也可能失败；不能只依赖取消信号清理订阅。
    if (dispatch?.mode === "single") dispatch.close?.();
  }
}

async function submit(ctx: Context, target: Target, prior?: Record<string, Json>) {
  const { params, channel, blobs } = target;
  const { version, dispatch } = channel;
  if (dispatch?.mode === "observe") return failed(ctx, "观察绑定禁止派单");
  const prepared = prior?.prepared;
  if (prepared !== undefined && !dispatch) throw new Error("缺少原派单窗口，禁止重发");
  ctx.report({ stage: "preparing" });
  if (!prior) await ctx.save({ stage: "preparing", version });
  if (dispatch && prepared === undefined) await acquire(ctx, channel, prior);
  // 托管模式只传内容存储，不能用宿主路径作为本机素材解析基准。
  const job = await channel.plan(params, blobs, false, prepared).catch(() =>
    failed(ctx, "生成预检失败，请核对模型、渠道选项、素材槽和补件摘要"));
  if (job.expected !== undefined && !validCount(job.expected)) return failed(ctx, "预期交付数量无效");
  const order: Order = { model: params.model, state: "queued", expected: job.expected };
  if (!dispatch) await acquire(ctx, channel, prior);
  ctx.signal.throwIfAborted();
  const results = await job.submit(ctx, order, async ready => {
    if (dispatch) {
      if (ready === undefined) return failed(ctx, "渠道缺少可接续的补件引用");
      if (prepared === undefined) {
        // 先清掉 submit 的申请号。关停后可直接按补件引用接回，不带窗口等素材。
        await ctx.save({ stage: "preparing", version, prepared: ready });
        ctx.setUsage({});
      }
      const attempt = randomUUID();
      for (;;) {
        await acquire(ctx, channel, prepared === undefined ? undefined : prior, ready);
        prior = undefined;
        // 仍为可撤回的 preparing。发前核对若被关停，接回原申请即可，不留下虚假外发意图。
        const blocked = await dispatch.beforeSend?.(ctx.signal, attempt);
        if (!blocked) break;
        ctx.report({ stage: "preparing", reason: blocked.reason });
        await ctx.save({ stage: "preparing", version, prepared: ready });
        ctx.setUsage({});
        await delay(blocked.retryMs, undefined, { signal: ctx.signal });
      }
      order.attempt = attempt;
    }
    const progress = { stage: "sending", ...identity(order) };
    ctx.report(progress);
    await ctx.save({ ...progress, version, expected: order.expected ?? null });
    if (channel.dependencies.some(name => ctx.faults.stopped(name))) {
      return failed(ctx, "站点或账户已停发，本项未提交", order);
    }
  });
  if (taskId(order.taskId)) return follow(ctx, target, order);
  if (order.taskId !== undefined) throw new Error("原单号无效，请对账，禁止重发");
  if (results) return collect(ctx, target, order, results);
  if (order.state === "failed") return failed(ctx, order.reason ?? "提交失败", order);
  return reconcile(ctx, target, order);
}

async function generate(provider: Provider | undefined, input: Json, ctx: Context) {
  const selected = await target(input, provider).catch(() =>
    failed(ctx, provider ? "请核对生成站点、模型和 JR_GENERATE_ROOT"
      : "请核对生成站点、模型、JR_GENERATE_PROVIDER 和 JR_GENERATE_ROOT"));
  return start(ctx, selected);
}

async function withdraw(provider: Provider | undefined, progress: Json, ctx: Context) {
  if (object(progress) && progress.stage === "preparing" && progress.id === undefined && progress.attempt === undefined) return;
  if (object(progress) && progress.stage === "running" && progress.started === false
    && taskId(progress.id) && taskId(progress.attempt)) {
    const { channel } = await target(ctx.input, provider);
    if (channel.version === progress.version && channel.dispatch?.mode === "single") {
      return channel.dispatch.withdraw(progress.id, progress.attempt);
    }
  }
  throw new Error("生成可能已发或开跑，请核对原单");
}

async function recover(provider: Provider | undefined, progress: Json, ctx: Context) {
  if (!object(progress)) throw new Error("缺少生成接续依据");
  const { stage, version, id, expected, refs, files, attempt, started } = progress;
  const selected = await target(ctx.input, provider).catch(() => { throw new Error("无法恢复原站点或取件目录"); });
  if (version !== selected.channel.version) throw new Error("生成线路或模块已改变，须恢复原版本");
  const single = selected.channel.dispatch?.mode === "single";
  if (attempt !== undefined && (!taskId(attempt) || !single)) throw new Error("缺少原派单窗口或尝试身份，禁止重发");
  if (stage === "preparing") {
    if (attempt !== undefined || id !== undefined) throw new Error("准备阶段已有外发身份，禁止重发");
    return start(ctx, selected, progress);
  }
  // 普通渠道没有可认回的尝试号。关停可能发生在保存 sending 之后、归还 submit 之前。
  if (!single && (stage === "sending" || stage === "unknown")) {
    ctx.setUsage({});
    throw new Error("无法确认受理，请对账，禁止重发");
  }
  const { model } = selected.params;
  if ((stage === "sending" || stage === "unknown") && single && taskId(attempt)) {
    if (expected != null && !validCount(expected)) throw new Error("预期交付数量无效，禁止重发");
    const saved = { stage, attempt, version, expected: expected ?? null } as const;
    await reserve(ctx, waiting, saved, progress);
    return reconcile(ctx, selected, { model, state: "unknown", attempt, expected: expected ?? undefined });
  }
  const original = { ...(taskId(attempt) && { attempt }) };
  if (stage === "running" && taskId(id) && (expected === null || validCount(expected))) {
    if (single) {
      if (!attempt || typeof started !== "boolean") throw new Error("缺少原尝试或开跑状态，禁止重发");
      const saved = { stage, id, version, ...original, expected, started } as const;
      await reserve(ctx, saved.started ? executing : waiting, saved, progress);
    }
    return follow(ctx, selected, { model, ...original, state: "running", taskId: id, expected: expected ?? undefined },
      undefined, started === true);
  }
  if (stage === "collecting" && (id === null || taskId(id)) && Array.isArray(refs) && refs.length
    && refs.every(validDigest) && Array.isArray(files) && files.length <= refs.length && files.every(content)) {
    ctx.setUsage({});
    ctx.report({ stage, ...original, ...(id && { id }), count: refs.length, saved: files.length });
    if (files.length === refs.length && (await Promise.all(files.map(file => selected.blobs.has(file.sha256)))).every(Boolean)) {
      return { files };
    }
    if (id) return follow(ctx, selected, { model, ...original, state: "running", taskId: id }, { refs, files });
  }
  throw new Error("缺少可核实的原单或完整交付，禁止重发");
}

export function createAction(provider?: Provider) {
  return { default: generate.bind(null, provider), resume: recover.bind(null, provider), cancel: withdraw.bind(null, provider) };
}

const action = createAction();
export default action.default;
export const { resume, cancel } = action;
