import { hostReader, type Device, type GpuState } from "./probes.ts";
import { gpuStream, type Transition } from "./gpu-stream.ts";

type Options = { gpu?: boolean; gpuIntervalMs?: number };
type Host = ReturnType<ReturnType<typeof hostReader>> & { atMs: number; windowMs: number | null };

// 每次装配或连续采集各自持有探针。读取最近值不推进记录器的 CPU 差分基线。
export function openProbes(options: Options, onDevice?: (device: Device) => void, onChange?: (value: Transition) => void) {
  const interval = options.gpuIntervalMs ?? 1000;
  const sample = hostReader();
  let host: Host | undefined;
  let previous = 0;
  let closing: Promise<void> | undefined;
  const reader = options.gpu === false ? undefined : gpuStream(interval, device => onDevice?.(device), onChange);

  function readHost() {
    const tick = performance.now();
    const windowMs = host ? Math.round(tick - previous) : null;
    previous = tick;
    host = { atMs: Date.now(), windowMs, ...sample() };
    return host;
  }

  function status(): GpuState {
    return reader?.status() ?? "disabled";
  }

  function latest(gpu = true) {
    if (closing) throw new Error("采集实例已关闭");
    const current = gpu && reader ? reader.latest() : { status: "disabled", atMs: null, devices: [] };
    return { host: { ...(host ?? readHost()) }, gpu: current };
  }

  function diagnostics() {
    return reader?.diagnostics() ?? { gpuRestarts: 0, lastGpuFault: null, maxGpuGapMs: null };
  }

  return {
    readHost, status, latest, diagnostics,
    snapshot(input: { gpu?: boolean }, { signal }: { signal: AbortSignal }) {
      signal.throwIfAborted();
      if (closing) throw new Error("采集实例已关闭");
      if (!host || performance.now() - previous >= 200) readHost();
      const value = latest(input.gpu);
      return input.gpu === false ? value : { ...value, diagnostics: diagnostics() };
    },
    close() {
      return closing ??= reader?.close() ?? Promise.resolve();
    },
  };
}

// 供嵌入方交给 JR createLifecycle。装配者决定共享范围和 GPU 周期。
export function monitorBinding({ gpu = true, gpuIntervalMs = 1000 }: Options = {}) {
  if (!Number.isInteger(gpuIntervalMs) || gpuIntervalMs < 1000 || gpuIntervalMs > 60000) {
    throw new RangeError("gpuIntervalMs 需要 1000 至 60000 的整数");
  }
  function create() {
    const probes = openProbes({ gpu, gpuIntervalMs });
    return { action: probes.snapshot, close: probes.close };
  }
  return { create, stop: (instance: ReturnType<typeof create>) => instance.close() };
}
