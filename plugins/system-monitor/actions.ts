import { setTimeout as delay } from "node:timers/promises";
import { collect, type Settings, type Sample } from "./collect.ts";
import { hostReader, watchGpu, type Device } from "./probes.ts";
import { MonitorStoreError, withStore } from "./store.ts";

type Operation = {
  signal: AbortSignal;
  report(value: object): void;
  fail(reason: string): never;
};

async function once(signal: AbortSignal) {
  const devices: Device[] = [];
  const reader = watchGpu(null, device => devices.push(device));
  const timeout = AbortSignal.timeout(4000);
  const deadline = AbortSignal.any([signal, timeout]);
  try {
    await Promise.race([reader.closed, new Promise<void>(resolve => {
      deadline.addEventListener("abort", () => resolve(), { once: true });
    })]);
    signal.throwIfAborted();
    return { atMs: Date.now(), status: timeout.aborted ? "timeout" : reader.status(), devices };
  } finally {
    await reader.stop();
  }
}

export async function snapshot(input: { gpu?: boolean }, { signal }: Operation) {
  signal.throwIfAborted();
  const host = hostReader();
  host();
  const readHost = async () => {
    await delay(200, undefined, { signal });
    return { atMs: Date.now(), ...host() };
  };
  const [usage, gpu] = await Promise.all([readHost(), input.gpu === false
    ? { atMs: Date.now(), status: "disabled", devices: [] } : once(signal)]);
  return { host: usage, gpu };
}

type Point<S extends Sample["stream"]> = { atMs: number; monotonicMs: number } & Extract<Sample, { stream: S }>["values"];

export async function series(input: Settings, { signal }: Operation) {
  const host: Point<"host">[] = [];
  const gpu: Point<"gpu">[] = [];
  const state: Point<"state">[] = [];
  const summary = await collect(input, signal, {
    maxGpuRows: 256,
    append(row) {
      const { atMs, monotonicMs } = row;
      switch (row.stream) {
        case "host": host.push({ atMs, monotonicMs, ...row.values }); break;
        case "gpu": gpu.push({ atMs, monotonicMs, ...row.values }); break;
        case "state": state.push({ atMs, monotonicMs, ...row.values }); break;
      }
    },
  });
  return { host, gpu, state, ...summary };
}

export async function watch(input: Settings, ctx: Operation) {
  return collect(input, ctx.signal, {
    live: true,
    append() {},
    report: (progress, latest) => ctx.report({ ...progress, latest: latest() }),
  });
}

export async function record(input: Settings & { live?: boolean }, ctx: Operation) {
  ctx.signal.throwIfAborted();
  try {
    return await withStore(async store => {
      const summary = await collect(input, ctx.signal, {
        append: row => store.append(row.stream, row.atMs, row.monotonicMs, row.values),
        live: input.live,
        report: (progress, latest) => ctx.report({ ...store.stats(), ...progress,
          ...(input.live ? { latest: latest() } : {}) }),
      });
      await store.flush();
      return { ...store.stats(), ...summary };
    });
  } catch (error) {
    if (error instanceof MonitorStoreError) ctx.fail(error.message);
    throw error;
  }
}
