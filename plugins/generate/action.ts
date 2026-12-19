import { hash } from "node:crypto";
import { Readable } from "node:stream";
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

function failed(ctx: Context, reason: string): never {
  ctx.report({ stage: "failed", reason });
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
    ctx.report({ stage: "collecting", count: refs.length, saved: files.length });
    await ctx.save({ stage: "collecting", version, id: order.taskId ?? null, refs, files });
  }
  await save();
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

async function follow(ctx: Context, target: Target, order: Order, saved?: Collection) {
  const results = await target.channel.query(ctx, order).catch(() => {
    ctx.signal.throwIfAborted();
    throw new Error("无法核实原单进度，请按原站点和版本续查");
  });
  if (results) return collect(ctx, target, order, results, saved);
  if (order.state === "failed") return failed(ctx, "原单生成失败");
  throw new Error("原单进度未确认，请按原单续查");
}

// 停发只影响新提交，等候故障解除时不占额度。
async function acquire(ctx: Context, channel: Target["channel"], prior?: Record<string, Json>) {
  const preparing = { stage: "preparing", version: channel.version } as const;
  const stopped = () => channel.dependencies.find(name => ctx.faults.stopped(name));
  for (;;) {
    ctx.signal.throwIfAborted();
    const blocked = stopped();
    if (blocked !== undefined && prior?.requestId === undefined) {
      await ctx.faults.wait(blocked, ctx.signal);
      continue;
    }
    await reserve(ctx, { submit: 1 }, preparing, prior);
    if (stopped() === undefined) return;
    // 先清掉获配编号，避免关停快照把已归还的目标当成可重放的获配。
    await ctx.save(preparing);
    ctx.setUsage({});
    prior = undefined;
  }
}

async function start(ctx: Context, target: Target, prior?: Record<string, Json>) {
  const { params, channel, blobs } = target;
  const { version } = channel;
  ctx.report({ stage: "preparing" });
  if (!prior) await ctx.save({ stage: "preparing", version });
  // 托管模式只传内容存储，不能用宿主路径作为本机素材解析基准。
  const job = await channel.plan(params, blobs, false).catch(() =>
    failed(ctx, "生成预检失败，请核对模型、渠道选项、素材槽和补件摘要"));
  if (job.expected !== undefined && !validCount(job.expected)) return failed(ctx, "预期交付数量无效");
  const order: Order = { model: params.model, state: "queued", expected: job.expected };
  await acquire(ctx, channel, prior);
  ctx.signal.throwIfAborted();
  const results = await job.submit(ctx, order, async () => {
    ctx.report({ stage: "sending" });
    await ctx.save({ stage: "sending", version });
    if (channel.dependencies.some(name => ctx.faults.stopped(name))) {
      return failed(ctx, "站点或账户已停发，本项未提交");
    }
  });
  if (taskId(order.taskId)) {
    // 先保存受理身份，再归还提交额度。崩溃时不得以新提交替代旧单。
    ctx.report({ stage: "running", id: order.taskId });
    await ctx.save({ stage: "running", version, id: order.taskId, expected: order.expected ?? null });
    ctx.setUsage({});
    return follow(ctx, target, order);
  }
  ctx.setUsage({});
  if (order.taskId !== undefined) throw new Error("原单号无效，请对账，禁止重发");
  if (results) return collect(ctx, target, order, results);
  if (order.state === "failed") return failed(ctx, order.reason ?? "提交失败");
  ctx.report({ stage: "unknown" });
  await ctx.save({ stage: "unknown", version });
  throw new Error("生成受理或同步交付未确认，请对账，禁止重发");
}

async function generate(provider: Provider | undefined, input: Json, ctx: Context) {
  const selected = await target(input, provider).catch(() =>
    failed(ctx, provider ? "请核对生成站点、模型和 JR_GENERATE_ROOT"
      : "请核对生成站点、模型、JR_GENERATE_PROVIDER 和 JR_GENERATE_ROOT"));
  return start(ctx, selected);
}

export function cancel(progress: Json) {
  if (!object(progress) || progress.stage !== "preparing") throw new Error("生成可能已发，请核对原单");
}

async function recover(provider: Provider | undefined, progress: Json, ctx: Context) {
  if (!object(progress)) throw new Error("缺少生成接续依据");
  const { stage, version, id, expected, refs, files } = progress;
  if (stage !== "preparing" || progress.requestId === undefined) ctx.setUsage({});
  if (stage !== "preparing" && stage !== "running" && stage !== "collecting") {
    throw new Error("无法确认受理，禁止重发");
  }
  const selected = await target(ctx.input, provider).catch(() => { throw new Error("无法恢复原站点或取件目录"); });
  if (version !== selected.channel.version) throw new Error("生成线路或模块已改变，须恢复原版本");
  if (stage === "preparing") return start(ctx, selected, progress);
  const { model } = selected.params;
  if (stage === "running" && taskId(id) && (expected === null || validCount(expected))) {
    return follow(ctx, selected, { model, state: "running", taskId: id, expected: expected ?? undefined });
  }
  if (stage === "collecting" && (id === null || taskId(id)) && Array.isArray(refs) && refs.length
    && refs.every(validDigest) && Array.isArray(files) && files.length <= refs.length && files.every(content)) {
    if (files.length === refs.length && (await Promise.all(files.map(file => selected.blobs.has(file.sha256)))).every(Boolean)) {
      return { files };
    }
    if (id) return follow(ctx, selected, { model, state: "running", taskId: id }, { refs, files });
  }
  throw new Error("缺少可核实的原单或完整交付，禁止重发");
}

export function createAction(provider?: Provider) {
  return { default: generate.bind(null, provider), resume: recover.bind(null, provider), cancel };
}

const action = createAction();
export default action.default;
export const { resume } = action;
