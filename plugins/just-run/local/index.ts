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
  if (config !== undefined && (project !== undefined || global)) throw new Error("--config、--project、--global 互斥");
  if (config !== undefined && (version !== undefined || submit)) throw new Error("--config 不能与 --version 或 --submit 并用");
  const { request: raw } = await readInvocation(target, input);
  if (config !== undefined) {
    const bindings = await loadConfig(config);
    const batch = { ...bindings, request: expandRequest(raw, bindings.registry) };
    return executeBatch(batch, preview);
  }
  const env = await openExecution({ project, global }, version);
  try {
    const batch = await env.request(raw);
    if (submit) {
      const { kind, tasks, schedule } = batch.request;
      if (kind !== "run" || schedule) throw new Error("--submit 只接受单项 run，批次和调度请用 batch submit");
      return await env.submit(tasks[0].action, tasks[0].input, { id });
    }
    return await executeBatch(batch, preview);
  } finally {
    await env.close();
  }
}

export const preview = command<LocalInput>(input => execute(input, true));
export const run = command<LocalInput>(input => execute(input, false));
