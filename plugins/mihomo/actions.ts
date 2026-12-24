import { connectionEnvelope } from "./frames.ts";
import { withPipe } from "./pipe.ts";

export function mihomoSummary(_input: unknown, ctx: { signal: AbortSignal }) {
  return withPipe(ctx.signal, async read => {
    const frame = await read("/connections");
    const observedAt = Date.now();
    const { rows, uploadTotal, downloadTotal } = connectionEnvelope(frame);
    return { observedAt, connectionCount: rows.length, uploadTotal, downloadTotal };
  });
}
