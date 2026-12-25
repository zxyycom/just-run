import { watchGpu, type Device, type GpuState } from "./probes.ts";

export type GpuFault = Extract<GpuState, "missing" | "failed" | "invalid" | "stalled">;
export type Transition = { gpuStatus: GpuState; gpuRestarts: number };

// 一次采集只有一个进程所有者。等待旧进程退出后才进入退避，停止时取消待启动项。
export function gpuStream(interval: number, onDevice: (device: Device) => void,
  onChange?: (value: Transition) => void) {
  const devices = new Map<string, { device: Device; atMs: number; tick: number }>();
  const staleMs = Math.max(5000, 3 * interval);
  let reader: ReturnType<typeof watchGpu> | undefined;
  let timer: NodeJS.Timeout | undefined;
  const started = performance.now();
  let stoppedAt: number | undefined;
  let status: GpuState = "starting";
  let restarts = 0, backoff = 1000, consecutive = 0;
  let fault: GpuFault | null = null;
  let last: number | undefined;
  let gap = 0;

  function change(next: GpuState) {
    if (stoppedAt !== undefined || status === next) return;
    status = next;
    if (next === "invalid" || next === "missing" || next === "failed" || next === "stalled") {
      consecutive = 0;
      fault = next;
      devices.clear();
    }
    onChange?.({ gpuStatus: status, gpuRestarts: restarts });
  }

  function arm() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      change("stalled");
      void reader?.stop();
    }, staleMs);
  }

  function start() {
    if (stoppedAt !== undefined) return;
    if (reader) restarts++;
    consecutive = 0;
    change("starting");
    const current = watchGpu(interval, device => {
      const tick = performance.now();
      gap = Math.max(gap, tick - (last ?? started));
      last = tick;
      if (++consecutive >= 3) backoff = 1000;
      arm();
      devices.set(device.uuid, { device, atMs: Date.now(), tick });
      onDevice(device);
    }, change);
    reader = current;
    arm();
    void current.closed.then(() => {
      clearTimeout(timer);
      if (stoppedAt !== undefined || status === "missing") return;
      timer = setTimeout(start, backoff);
      backoff = Math.min(60_000, 2 * backoff);
    });
  }
  start();

  return {
    status: () => status,
    diagnostics() {
      return { gpuRestarts: restarts, lastGpuFault: fault,
        maxGpuGapMs: last === undefined ? null : Math.round(Math.max(gap, (stoppedAt ?? performance.now()) - last)) };
    },
    latest() {
      const now = performance.now();
      const rows = [];
      let atMs = 0;
      for (const [uuid, item] of devices) {
        if (now - item.tick > staleMs) devices.delete(uuid);
        else if (status === "ok") {
          rows.push({ ...item.device, atMs: item.atMs });
          atMs = Math.max(atMs, item.atMs);
        }
      }
      return { status, atMs: atMs || null, devices: rows };
    },
    async close() {
      stoppedAt ??= performance.now();
      clearTimeout(timer);
      await reader?.stop();
    },
  };
}
