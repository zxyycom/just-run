import { loadConfig } from "../../../src/config.ts";
import { readInvocation } from "../../cli/file-input.ts";
import { executeBatch } from "../../../src/entrypoints.ts";
import { expandRequest } from "../../../src/request.ts";
import { openExecution } from "../../../src/project-entry.ts";
import { command } from "../terminal.ts";

type LocalInput = {
  target: string; input?: string; config?: string; version?: string;
  project?: string; global?: boolean; submit?: boolean; id?: string;
};

async function execute({ target, input, config, version, project, global, submit, id }: LocalInput, preview: boolean) {
  if (id !== undefined && !submit) throw new Error("--id 需要 --submit");
  if (preview && submit) throw new Error("preview 不支持 --submit");
  if ([config !== undefined, project !== undefined, global].filter(Boolean).length > 1) {
    throw new Error("--config、--project、--global 互斥");
  }
  if (config !== undefined && (version !== undefined || submit)) throw new Error("--config 不能与 --version 或 --submit 并用");
  const { request: raw } = await readInvocation(target, input);
  if (config !== undefined) {
    const bindings = await loadConfig(config);
    const batch = { ...bindings, request: expandRequest(raw, bindings.registry) };
    return executeBatch(batch, preview);
  }
  const env = await openExecution({ project, global }, version);
  try {
    if (submit) return await env.submitRequest(raw, id);
    return await executeBatch(await env.request(raw), preview);
  } finally {
    await env.close();
  }
}

export const preview = command<LocalInput>(input => execute(input, true));
export const run = command<LocalInput>(input => execute(input, false));
