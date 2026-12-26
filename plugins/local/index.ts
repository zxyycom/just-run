import { loadConfig } from "./modules.ts";
import { executeBatch } from "@just-run/execution";
import { expandRequest } from "@just-run/dsl/request";
import { readInvocation } from "@just-run/inputs/invocation";
import { command } from "@just-run/cli/terminal";

type LocalInput = {
  target: string; input?: string; config?: string; version?: string;
  in?: string; global?: boolean; submit?: boolean; id?: string;
};

async function execute({ target, input, config, version, in: directory, global, submit, id }: LocalInput, preview: boolean) {
  if (id !== undefined && !submit) throw new Error("--id 需要 --submit");
  if (preview && submit) throw new Error("preview 不支持 --submit");
  if ([config !== undefined, directory !== undefined, global].filter(Boolean).length > 1) {
    throw new Error("--config、--in、--global 互斥");
  }
  if (config !== undefined && (version !== undefined || submit)) throw new Error("--config 不能与 --version 或 --submit 并用");
  const { request: raw } = await readInvocation(target, input);
  if (config !== undefined) {
    const bindings = await loadConfig(config);
    const batch = { ...bindings, request: expandRequest(raw, bindings.registry) };
    return executeBatch(batch, preview);
  }
  const { openExecution } = await import("./open.ts");
  const env = await openExecution({ in: directory, global }, version);
  try {
    if (submit) return await env.submitRequest(raw, id);
    return await executeBatch(await env.request(raw), preview);
  } finally {
    await env.close();
  }
}

export const preview = command<LocalInput>(input => execute(input, true));
export const run = command<LocalInput>(input => execute(input, false));
