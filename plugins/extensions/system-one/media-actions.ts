import { resolveInput, type InputContext, type Invocation } from "./check.ts";
import { observer } from "./metrics.ts";
import { systemOneSettings } from "./settings.ts";
import decide, { inspectMedia, type Attempt, type DecisionRequest } from "./src/action.ts";

type MediaContext = InputContext & { signal: AbortSignal };
type RunContext = MediaContext & {
  call(slot: object, input: DecisionRequest | Attempt): Promise<unknown>;
};

// 读取附件需要受信的 mediaRoot；只有发送才取用请求的回调槽位。
export async function checkMedia(request: Invocation, ctx: MediaContext) {
  return inspectMedia(await resolveInput(request, ctx), ctx.signal);
}

export async function run(request: Invocation & { via: object }, ctx: RunContext) {
  const resolved = await resolveInput(request, ctx);
  const { via, onAttempt } = request;
  const settings = systemOneSettings();
  const observe = observer(settings, onAttempt && (attempt => ctx.call(onAttempt, attempt)));
  return decide(resolved, wire => ctx.call(via, wire), ctx.signal, observe, settings);
}
