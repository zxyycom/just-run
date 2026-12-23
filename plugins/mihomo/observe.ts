import { fastFrame, port, providers, proxies, slowFrame } from "./frames.ts";
import { portNumber, withPipe } from "./pipe.ts";

export function readController(signal?: AbortSignal) {
  return withPipe(signal, async read => {
    const sources = providers(await read("/providers/proxies"));
    const entries = proxies(await read("/proxies"));
    const frame = await read("/connections");
    const observedAt = Date.now();
    return { providers: sources, proxies: entries, connections: slowFrame(frame), observedAt };
  });
}

export function connectionReader() {
  const cache: { path?: string } = {};
  return (signal?: AbortSignal) => withPipe(signal, async read => fastFrame(await read("/connections")), cache);
}

export function mixedPort(signal?: AbortSignal) {
  return withPipe(signal, async read => portNumber(port(await read("/configs"))));
}
