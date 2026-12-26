import { jsonBytes, prepare, summary } from "./plan.ts";

export function inspect(request: unknown) {
  const plan = prepare(request);
  const { parts, protocol } = plan;
  const requestBytes = parts.every(part => typeof part === "string")
    ? jsonBytes(protocol.body(plan, parts.map(protocol.text)))
    : null;
  return { ...summary(plan), requestBytes };
}
