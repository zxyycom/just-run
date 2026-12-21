import { spawn } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { createInterface } from "node:readline";

// 差分只跨同一会话的两次读数。内核计时未推进或 CPU 数变化时不报百分比。
function cpuCounters() {
  const processors = cpus();
  let idle = 0, total = 0;
  for (const { times } of processors) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { count: processors.length, idle, total };
}

export function cpuBusy(previous: ReturnType<typeof cpuCounters> | undefined, now: ReturnType<typeof cpuCounters>) {
  if (!previous || previous.count !== now.count) return null;
  const elapsed = now.total - previous.total, idle = now.idle - previous.idle;
  return elapsed > 0 && idle >= 0 && idle <= elapsed ? Math.round((1 - idle / elapsed) * 1000) / 10 : null;
}

export function hostReader() {
  let previous: ReturnType<typeof cpuCounters> | undefined;
  return () => {
    const current = cpuCounters();
    const cpuBusyPct = cpuBusy(previous, current);
    previous = current;
    return { cpuBusyPct, logicalCpus: current.count, totalBytes: totalmem(), freeBytes: freemem() };
  };
}

const fields = [
  "index", "uuid", "utilization.gpu", "utilization.memory", "memory.used", "memory.total",
  "power.draw", "power.limit", "temperature.gpu", "clocks.current.graphics", "clocks.current.memory",
];

function reading(value: string, limit = Number.MAX_SAFE_INTEGER) {
  if (/^(?:\[?N\/A\]?|\[Not Supported\]|\[Not Available\])$/i.test(value)) return null;
  const n = Number(value);
  if (!/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(n) || n > limit) throw new RangeError("invalid GPU value");
  return n;
}

export function parseGpu(line: string) {
  const row = line.split(",").map(value => value.trim());
  if (row.length !== fields.length || !/^\d{1,5}$/.test(row[0]) || !/^GPU-[a-f0-9-]{8,64}$/i.test(row[1])) return null;
  try {
    const usedMiB = reading(row[4]), totalMiB = reading(row[5]);
    if (usedMiB !== null && totalMiB !== null && usedMiB > totalMiB) return null;
    return {
      index: Number(row[0]), uuid: row[1], busyPct: reading(row[2], 100), memoryBusyPct: reading(row[3], 100),
      usedMiB, totalMiB, powerW: reading(row[6]), powerLimitW: reading(row[7]), tempC: reading(row[8]),
      coreMHz: reading(row[9]), memoryMHz: reading(row[10]),
    };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

export type Device = NonNullable<ReturnType<typeof parseGpu>>;
export type ProbeState = "starting" | "ok" | "missing" | "failed" | "invalid";
export type GpuState = ProbeState | "disabled" | "stalled";

// 一个读取进程只负责解读设备输出和报告状态。持续采集由上层管理重启。
export function watchGpu(intervalMs: number | null, onDevice: (device: Device) => void,
  onState?: (state: ProbeState) => void) {
  const args = ["--query-gpu=" + fields.join(","), "--format=csv,noheader,nounits"];
  if (intervalMs !== null) args.push("--loop-ms=" + intervalMs);
  const child = spawn("nvidia-smi", args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  let state: ProbeState = "starting";
  let stopping = false;
  function change(next: ProbeState) {
    if (stopping || state === next) return;
    state = next;
    onState?.(state);
  }
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on("line", line => {
    if (stopping) return;
    const device = parseGpu(line);
    if (!device) { change("invalid"); return; }
    change("ok");
    onDevice(device);
  });
  child.on("error", error => {
    change("code" in error && error.code === "ENOENT" ? "missing" : "failed");
  });
  lines.on("error", () => change("failed"));
  const closed = new Promise<void>(resolve => {
    child.once("close", code => {
      if (state !== "missing" && (intervalMs !== null || code !== 0 || state === "starting")) change("failed");
      resolve();
    });
  });
  return {
    closed,
    status: () => state,
    async stop() {
      stopping = true;
      lines.close();
      if (child.pid && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    },
  };
}
