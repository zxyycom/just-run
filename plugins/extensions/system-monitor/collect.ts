import { setTimeout as delay } from "node:timers/promises";
import { openProbes } from "./live.ts";
import type { Transition } from "./gpu-stream.ts";
import type { Device, GpuState } from "./probes.ts";

export type Settings = { durationSeconds: number; hostIntervalMs?: number; gpuIntervalMs?: number; gpu?: boolean };
type Probes = ReturnType<typeof openProbes>;
type Host = Omit<ReturnType<Probes["readHost"]>, "atMs"> & { missed: number };
type State =
  | { event: "start"; hostMs: number; gpuMs: number | null }
  | Transition
  | { event: "cancelled" | "stop"; gpuStatus: GpuState; dropped: number; missedHostTicks: number; health: Summary["health"] };
export type Sample = { atMs: number; monotonicMs: number } & (
  | { stream: "host"; values: Host }
  | { stream: "gpu"; values: Device }
  | { stream: "state"; values: State }
);
type Summary = {
  hostSamples: number; gpuSamples: number; dropped: number; missedHostTicks: number;
  gpuStatus: GpuState; elapsedMs: number;
  health: ReturnType<Probes["diagnostics"]> & {
    quality: "pending" | "complete" | "partial" | "unavailable";
    peakQueued: number; maxHostDelayMs: number; droppedStates: number;
  };
};
const queueLimit = 256;

type Receiver = {
  append(sample: Sample): void | Promise<void>;
  report?(summary: Summary, latest: Probes["latest"]): void;
  live?: boolean;
  maxGpuRows?: number;
};

// 一次调用持有一份计时基线和一个设备进程。每行交给本地接收方，不产生逐秒的 JR 调用。
export async function collect(input: Settings, signal: AbortSignal, receiver: Receiver) {
  signal.throwIfAborted();
  const hostMs = input.hostIntervalMs ?? 5000;
  const gpuMs = input.gpuIntervalMs ?? 1000;
  const origin = performance.now();
  const elapsed = () => Math.floor(performance.now() - origin);
  const stamp = () => ({ atMs: Date.now(), monotonicMs: elapsed() });
  const end = input.durationSeconds * 1000;
  let hostSamples = 0, gpuSamples = 0, dropped = 0, missedHostTicks = 0;
  let nextHost = 0, nextReport = 0;
  let peakQueued = 0, maxHostDelayMs = 0, droppedStates = 0;
  let changed = false;
  const queue: Sample[] = [];
  let received = 0;
  function enqueue(row: Extract<Sample, { stream: "state" | "gpu" }>) {
    if (row.monotonicMs >= end || signal.aborted) return;
    if (row.stream === "gpu") {
      if (queue.length >= queueLimit || received >= (receiver.maxGpuRows ?? Infinity)) {
        dropped++;
        return;
      }
      received++;
    } else if (queue.length >= queueLimit) {
      // 积压时保留最新状态，分别计数被挤出的设备行与状态行。
      if (queue.pop()?.stream === "gpu") {
        dropped++;
        received--;
      } else droppedStates++;
    }
    queue.push(row);
    peakQueued = Math.max(peakQueued, queue.length);
  }
  const probes = openProbes(input,
    values => enqueue({ ...stamp(), stream: "gpu", values }),
    values => {
      changed = true;
      enqueue({ ...stamp(), stream: "state", values });
    });

  function summary(finishedAt?: number): Summary {
    const gpuStatus = probes.status();
    const diagnostics = probes.diagnostics();
    const waiting = !gpuSamples && gpuStatus === "starting" && !diagnostics.lastGpuFault;
    const gap = (diagnostics.maxGpuGapMs ?? 0) > 2 * gpuMs;
    let quality: Summary["health"]["quality"] = "complete";
    if (finishedAt === undefined && waiting) quality = "pending";
    else if (!hostSamples || (!gpuSamples && gpuStatus !== "disabled")) quality = "unavailable";
    else if (diagnostics.lastGpuFault || gap || dropped || droppedStates || missedHostTicks) quality = "partial";
    return { hostSamples, gpuSamples, dropped, missedHostTicks, gpuStatus, elapsedMs: finishedAt ?? elapsed(),
      health: { ...diagnostics, quality, peakQueued, maxHostDelayMs, droppedStates } };
  }
  async function drain() {
    for (const row of queue.splice(0)) {
      await receiver.append(row);
      if (row.stream === "gpu") gpuSamples++;
    }
  }
  let finished = false;
  let endStamp: ReturnType<typeof stamp>;
  try {
    await receiver.append({ ...stamp(), stream: "state", values: { event: "start", hostMs, gpuMs: input.gpu === false ? null : gpuMs } });
    await receiver.append({ ...stamp(), stream: "state", values: { gpuStatus: probes.status(), gpuRestarts: 0 } });
    while (elapsed() < end) {
      signal.throwIfAborted();
      await drain();
      const now = elapsed();
      if (now >= end) break;
      if (now >= nextHost) {
        maxHostDelayMs = Math.max(maxHostDelayMs, now - nextHost);
        const missed = Math.floor((now - nextHost) / hostMs);
        missedHostTicks += missed;
        nextHost += (missed + 1) * hostMs;
        const { atMs, ...values } = probes.readHost();
        await receiver.append({ atMs, monotonicMs: elapsed(), stream: "host", values: { ...values, missed } });
        hostSamples++;
      }
      if (now >= nextReport || changed) {
        changed = false;
        receiver.report?.(summary(), probes.latest);
        const period = receiver.live ? 1000 : 30_000;
        nextReport = (Math.floor(now / period) + 1) * period;
      }
      const remaining = Math.min(nextHost, nextReport, end) - elapsed();
      if (remaining > 0) await delay(Math.min(1000, remaining), undefined, { signal });
    }
    finished = true;
  } finally {
    endStamp = stamp();
    await probes.close();
    if (!finished && signal.aborted) await finish("cancelled");
  }
  return finish(signal.aborted ? "cancelled" : "stop");

  async function finish(event: "cancelled" | "stop") {
    // 计入尾段漏采，结束或取消时刻本身不属于采样窗口。
    const until = Math.min(endStamp.monotonicMs, end);
    if (nextHost < until) missedHostTicks += Math.ceil((until - nextHost) / hostMs);
    await drain();
    const result = summary(endStamp.monotonicMs);
    await receiver.append({ ...endStamp, stream: "state", values: {
      event, gpuStatus: result.gpuStatus, dropped, missedHostTicks, health: result.health,
    } });
    return result;
  }
}
