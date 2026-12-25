import assert from "node:assert/strict";
import { object, type Json } from "../../packages/runtime/core/model.ts";
import type { Host } from "../support/host.ts";

export async function preview(host: Host, input: Record<string, Json>) {
  const plan = await host.manage("preview-attach", input);
  assert("preview" in plan && object(plan.preview) && typeof plan.preview.revision === "string");
  const { revision, entry, actions, rules } = plan.preview;
  return { revision, entry, actions, rules };
}

export async function attach(host: Host, input: Record<string, Json>) {
  const { revision } = await preview(host, input);
  await host.manage("attach", { ...input, revision });
  return revision;
}
