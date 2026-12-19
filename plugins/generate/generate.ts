import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createBlobs } from "../../src/blobs.ts";
import { object, type Binding, type Context, type Json, type Quotas } from "../../src/model.ts";
import { connect, taskId, type Connection, type Prompt } from "./channel.ts";
import { faultName, submission, type FaultOptions } from "./faults.ts";
import { content, contentSchema, expression, publicUrl, type Content } from "./upload.ts";
import { reserve } from "./usage.ts";

type Generate = Connection & {
  version: string;
  root: string;
  maxMedia: number;
  uploads?: Record<string, readonly string[]>;
  submit?: Quotas;
  faults?: FaultOptions;
  inFlight?: Quotas;
  pollMs?: number;
  reconcile?: (attempt: string, signal: AbortSignal) => Promise<{ id: string } | "rejected">;
};

function schema(maxItems: number, hosts: string[]) {
  const via = { ...expression, propertyNames: { enum: hosts.map(name => "$" + name) },
    additionalProperties: { type: "object", maxProperties: 0 } };
  return {
    type: "object", required: ["prompt"], additionalProperties: false,
    properties: {
      prompt: { type: "string", pattern: "\\S" }, backend: { type: "object" },
      duration: { type: "integer", minimum: 1 }, ratio: { type: "string" }, resolution: { type: "string" },
      media: {
        type: "array", maxItems,
        items: {
          type: "object", required: ["role", "from"], additionalProperties: false,
          properties: {
            role: { type: "string", pattern: "^[a-z][a-z0-9_]*$" },
            from: { anyOf: [contentSchema, expression, { type: "string", pattern: "^https?://[^?#@\\s]+$" }] },
            via: hosts.length ? via : false,
          },
          if: { properties: { from: contentSchema } },
          then: { required: ["via"] },
        },
      },
    },
  };
}

// 先核对整项的目的与媒体角色，再让任何上传器接触字节。按原顺序组装 JS 的两种素材视图。
async function prepare(value: Json, ctx: Context, options: Generate): Promise<Prompt> {
  if (!object(value) || typeof value.prompt !== "string") throw new Error("需要生成参数");
  const { prompt, backend = {}, media = [], duration, ratio, resolution } = value;
  if (!object(backend) || !Array.isArray(media) || media.length > options.maxMedia) throw new Error("生成参数或素材数量无效");
  const input: Prompt = {
    model: options.model, prompt, backend, media: Object.create(null), orderedMedia: [],
    ...(typeof duration === "number" && { duration }),
    ...(typeof ratio === "string" && { ratio }),
    ...(typeof resolution === "string" && { resolution }),
  };
  // 先查整项的上传授权，避免后面的目标未获准时已经读取素材。
  for (const item of media) {
    if (object(item) && item.via !== undefined) ctx.checkPermission(item.via);
  }
  const sources = [];
  for (const item of media) {
    if (!object(item) || typeof item.role !== "string") throw new Error("素材缺少角色");
    const { role, via } = item;
    const from = await ctx.get(item.from);
    if (typeof from === "string") {
      if (via !== undefined) throw new Error("已有 URL 无需指定上传器");
      sources.push({ role, url: publicUrl(from) });
    } else {
      if (!content(from) || !object(via)) throw new Error("托管素材需要通过 via 指名上传器");
      const host = Object.keys(via)[0].slice(1);
      if (!options.uploads || !Object.hasOwn(options.uploads, host) || !options.uploads[host].includes(role)) {
        throw new Error("指定上传器不支持该素材角色：" + role);
      }
      sources.push({ role, via, from });
    }
  }
  // 解析来源期间可能撤权。首个端点外发前须再次核对所有要用的目标。
  for (const item of sources) if (item.via) ctx.checkPermission(item.via);
  for (const item of sources) {
    let url = item.url;
    if (item.via) {
      if (options.authorize() !== true) throw new Error("素材发布前生成授权已撤回");
      const result = await ctx.call(item.via, { from: item.from });
      if (!object(result) || result.sha256 !== item.from.sha256) throw new Error("上传结果与原素材不符");
      url = publicUrl(result.url);
    }
    if (!url) throw new Error("缺少素材链接");
    (input.media[item.role] ??= []).push(url);
    input.orderedMedia.push({ role: item.role, source: "url", url });
  }
  return input;
}

type Collection = { refs: string[]; files: Content[] };

export function createGenerate(options: Generate): Binding {
  const { root, version, authorize, inFlight = {}, faults, pollMs = 2000 } = options;
  const submit = options.submit ?? { submit: 1 };
  if (Object.keys(submit).some(name => Object.hasOwn(inFlight, name))) throw new Error("提交与在途额度不能重名");
  const channel = connect(options);
  const site = faultName(faults?.site ?? channel.origin);
  const account = faults?.account === undefined ? undefined : faultName(faults.account);
  if (site === account) throw new Error("生成站点和账号须使用不同的故障依赖名");
  const blobs = createBlobs(root);

  function failed(ctx: Context, reason: string): never {
    ctx.report({ stage: "failed", reason });
    return ctx.fail(reason);
  }

  async function follow(ctx: Context, id: string, saved?: Collection, resuming = false) {
    if (!saved) {
      // 先保存上游已给出的原单号。即使调整占用失败，也能直接续查而不是只剩发送意图。
      ctx.report({ stage: "running", id });
      await ctx.save({ stage: "running", id });
    }
    // 提交时已一次取得两组额度，正常转入查单只做归还。
    if (saved) ctx.setUsage({});
    else if (!resuming) ctx.setUsage(inFlight);
    if (saved && saved.files.length === saved.refs.length
      && (await Promise.all(saved.files.map(file => blobs.has(file.sha256)))).every(Boolean)) {
      return { id, files: saved.files };
    }
    for (;;) {
      ctx.signal.throwIfAborted();
      const reply = await channel.query(id, ctx.signal);
      if (reply.kind === "failed") return failed(ctx, "上游任务已失败");
      if (reply.kind === "invalid-output") return failed(ctx, "上游已完成但输出引用无效");
      if (reply.kind === "pending") {
        await delay(pollMs, undefined, { signal: ctx.signal });
        continue;
      }
      const refs = reply.files.map(item => item.ref);
      if (saved && (saved.refs.length !== refs.length || saved.refs.some((ref, i) => ref !== refs[i]))) {
        throw new Error("续取时输出引用与原单不符");
      }
      const files = saved?.files ?? [];
      const save = () => {
        ctx.report({ stage: "collecting", id, count: refs.length, saved: files.length });
        return ctx.save({ stage: "collecting", id, refs, files });
      };
      await save();
      ctx.setUsage({});
      for (const [i, item] of reply.files.entries()) {
        if (files[i] && await blobs.has(files[i].sha256)) continue;
        files[i] = await channel.collect(root, item.url, ctx.signal);
        await save();
      }
      return { id, files };
    }
  }

  async function isolate(ctx: Context, attempt: string, resuming = false) {
    if (!resuming) ctx.setUsage(inFlight);
    ctx.report({ stage: "unknown", attempt });
    await ctx.save({ stage: "unknown", attempt });
    const reconcile = options.reconcile;
    if (!reconcile) throw new Error("生成受理不明，保留在途名额等待对账");
    const decision = await reconcile(attempt, ctx.signal);
    if (decision === "rejected") return failed(ctx, "对账确认未受理");
    if (!taskId(decision.id)) throw new Error("对账缺少可靠的上游任务号");
    return follow(ctx, decision.id, undefined, true);
  }

  async function start(input: Json, ctx: Context, prior?: Record<string, Json>) {
    if (authorize() !== true) return failed(ctx, "未授权向指定生成站点提交");
    // 同名同版实例重建后沿用停发状态，不能靠凭据、随机数或模型名标识账号。
    const dependency = account ?? "account:" + JSON.stringify([site, ctx.action, version]);
    ctx.report({ stage: "preparing" });
    if (!prior) await ctx.save({ stage: "preparing" });
    else if (prior.requestId === undefined) ctx.setUsage({});
    let prompt: Prompt | undefined;
    const attempt = randomUUID();
    const demand = { ...submit, ...inFlight };
    for (;;) {
      const gate = submission(ctx, site, dependency, faults?.classify);
      const name = gate.blocked();
      if (name) {
        // 已登记的原申请须先接回，不能另领新号，也不能在停发中重新准备素材。
        if (prior?.requestId !== undefined) {
          await reserve(ctx, demand, { stage: "preparing" }, prior);
          await ctx.save({ stage: "preparing" });
          ctx.setUsage({});
          prior = undefined;
          continue;
        }
        await ctx.faults.wait(name, ctx.signal);
        continue;
      }
      if (!prompt) {
        prompt = await prepare(input, ctx, options);
        continue; // 上传期间也可能停发。
      }
      await reserve(ctx, demand, { stage: "preparing" }, prior);
      prior = undefined;
      if (authorize() !== true) return failed(ctx, "提交前授权已撤回");
      if (gate.blocked()) {
        await ctx.save({ stage: "preparing" });
        ctx.setUsage({});
        continue;
      }
      ctx.report({ stage: "sending", attempt });
      await ctx.save({ stage: "sending", attempt });
      ctx.signal.throwIfAborted();
      if (authorize() !== true) return failed(ctx, "提交前授权已撤回");
      if (!gate.blocked()) {
        const reply = await channel.submit(prompt, ctx.signal, gate);
        if (reply.kind === "invalid") return failed(ctx, "渠道提交前校验失败，请检查参数和受信绑定");
        if (reply.kind === "rejected") return failed(ctx, "生成提交明确未受理");
        if (reply.kind === "unknown") return isolate(ctx, attempt);
        if (reply.kind === "pending") return follow(ctx, reply.id);
      }
      // 保存意图或异步组包期间停发，确认尚未进入 POST 才能退回准备态。
      ctx.setUsage({});
      ctx.report({ stage: "preparing" });
      await ctx.save({ stage: "preparing" });
    }
  }

  return {
    version, uses: {}, slots: ["/media/*/from", "/media/*/via"],
    schema: schema(options.maxMedia, Object.keys(options.uploads ?? {})),
    plugin: {
      default: start,
      cancel(progress) {
        if (!object(progress) || progress.stage !== "preparing") throw new Error("生成可能已外发，须按原身份核对");
      },
      async resume(progress, ctx) {
        if (!object(progress)) throw new Error("生成接续进度无效");
        const { stage, id, attempt, refs, files } = progress;
        if (stage === "preparing") return start(ctx.input, ctx, progress);
        if ((stage === "sending" || stage === "unknown") && taskId(attempt)) {
          await reserve(ctx, inFlight, { stage, attempt }, progress);
          return isolate(ctx, attempt, true);
        }
        if (stage === "running" && taskId(id)) {
          await reserve(ctx, inFlight, { stage, id }, progress);
          return follow(ctx, id, undefined, true);
        }
        if (stage === "collecting" && taskId(id) && Array.isArray(refs) && refs.length
          && refs.every(ref => typeof ref === "string") && Array.isArray(files)
          && files.length <= refs.length && files.every(content)) return follow(ctx, id, { refs, files });
        throw new Error("生成接续缺少可靠身份，禁止重发");
      },
    },
  };
}
