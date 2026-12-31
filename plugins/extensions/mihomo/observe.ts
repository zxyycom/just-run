import {
  configPort, fallbackProjection, fastEvidence, fastFrame, providers, proxies, slowEvidence, slowFrame,
  type Projection,
} from "./frames.ts";
import { withPipe } from "./pipe.ts";

function controller<T>(signal: AbortSignal | undefined, project: Projection<T>) {
  return withPipe(signal, async read => {
    const sources = providers(await read("/providers/proxies"));
    const entries = proxies(await read("/proxies"));
    const frame = await read("/connections");
    const observedAt = Date.now();
    return { providers: sources, proxies: entries, connections: slowFrame(frame, project), observedAt };
  });
}

function reader<T>(project: Projection<T>) {
  const cache: { path?: string } = {};
  return (signal?: AbortSignal) => withPipe(signal, async read => fastFrame(await read("/connections"), project), cache);
}

export function readController(signal?: AbortSignal) {
  return controller(signal, fallbackProjection("slow"));
}

export function connectionReader() {
  return reader(fallbackProjection("fast"));
}

export const withProcessEvidence = {
  readController(signal?: AbortSignal) {
    return controller(signal, slowEvidence);
  },
  connectionReader() {
    return reader(fastEvidence);
  },
};

export function mixedPort(signal?: AbortSignal) {
  return withPipe(signal, async read => configPort(await read("/configs")));
}
