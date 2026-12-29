import { createHash } from "node:crypto";
import * as v from "valibot";
import { magpieSettings } from "./defaults.ts";
import {
  accountFields,
  readCache,
  resolveCacheFile,
  routePin,
  saveCache,
  type Route,
} from "./cache.ts";
import {
  checkActive,
  readGateway,
  refreshHint,
  requestLocal,
  timedSignal,
  verifyIdentity,
  type ActionContext,
  type Gateway,
} from "./gateway.ts";

const accountList = v.object({
  data: v.array(v.object({ ...accountFields, pin: v.optional(v.unknown()) })),
});
const accountFilter = v.strictObject({
  provider: v.optional(v.pipe(v.string(), v.nonEmpty())),
});

function parseRoutes(response: unknown): Route[] {
  const result = v.safeParse(accountList, response);
  if (!result.success) {
    throw new Error("Magpie：账户响应格式错误");
  }
  // 缺少有效路由标识的启用账户仍参与计数，不能误判为唯一。
  return result.output.data.map(({ provider, on, pin }) => ({
    provider,
    on,
    pin: on && v.is(routePin, pin) ? pin : null,
  }));
}

async function discover(target: Gateway, file: string, signal: AbortSignal) {
  await verifyIdentity(target.port, signal);
  const data = parseRoutes(await requestLocal(target.port, "/v1/magpie/accounts", signal));
  // 跨越两个请求后实例可能已经变化，不能保存旧路由或向旧端口发送正文。
  const current = await readGateway(signal, target.settings);
  if (current.instance !== target.instance) {
    throw new Error("Magpie：发现期间本机实例已变化；" + refreshHint);
  }
  await saveCache(file, current, data, signal);
  return data;
}

type Lookup = {
  refresh: boolean;
  controller: AbortController;
  waiters: number;
};
type Pending = {
  lookup: Lookup;
  result: Promise<Route[]>;
};

const loading = new Map<string, Pending>();

async function loadRoutes(key: string, target: Gateway, file: string, lookup: Lookup) {
  try {
    const signal = timedSignal(lookup.controller.signal);
    if (!lookup.refresh) {
      const saved = await readCache(file, target.instance, signal);
      // 读缓存期间若收到显式刷新，所有等待者一起重新发现。
      if (saved && !lookup.refresh) {
        return saved;
      }
    }
    return await discover(target, file, signal);
  } finally {
    // 决定返回缓存命中时立即解除共享，后到的 refresh 不能接收已选定的旧结果。
    if (loading.get(key)?.lookup === lookup) {
      loading.delete(key);
    }
  }
}

async function waitForRoutes({ lookup, result }: Pending, signal: AbortSignal) {
  lookup.waiters++;
  const cancelled = Promise.withResolvers<void>();
  const onAbort = () => {
    // 只在最后一个调用取消时中断共享 I/O，并等它完成清理。
    lookup.waiters--;
    if (lookup.waiters === 0) {
      lookup.controller.abort();
    } else {
      cancelled.resolve();
    }
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([result, cancelled.promise]);
    checkActive(signal, "查询路由");
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function routes(target: Gateway, refresh: boolean, signal: AbortSignal) {
  const file = await resolveCacheFile(target);
  checkActive(signal, "查询路由");
  const key = JSON.stringify([file, target.instance]);
  const pending = loading.get(key);
  if (pending && !pending.lookup.controller.signal.aborted) {
    pending.lookup.refresh ||= refresh;
    return waitForRoutes(pending, signal);
  }

  // 读取路由前登记共享任务和取消监听。合并缓存读取，避免 Windows 替换时仍有读者。
  const lookup = { refresh, controller: new AbortController(), waiters: 0 };
  const result = Promise.resolve().then(() => loadRoutes(key, target, file, lookup));
  const active = { lookup, result };
  loading.set(key, active);
  return waitForRoutes(active, signal);
}

function alias({ provider, pin }: Route) {
  if (!pin) {
    return null;
  }
  const digest = createHash("sha256").update(JSON.stringify([provider, pin])).digest("hex");
  return "acct-" + digest.slice(0, 24);
}

type Selection = {
  provider: string;
  account?: string;
  signal: AbortSignal;
};

export async function selectAccountPin(target: Gateway, selection: Selection) {
  const { provider, account, signal } = selection;
  const data = await routes(target, false, signal);
  const matches = data.filter(row =>
    row.on && row.provider === provider && (account === undefined || alias(row) === account)
  );
  if (matches.length !== 1 || !matches[0].pin) {
    throw new Error(
      "Magpie：需要唯一且可指定的启用账户，请通过 jr-magpie accounts 选择账户别名；" + refreshHint,
    );
  }
  return matches[0].pin;
}

async function summary(refresh: boolean, context?: ActionContext) {
  const signal = timedSignal(context?.signal);
  const target = await readGateway(signal, magpieSettings());
  const data = await routes(target, refresh, signal);
  const counts = new Map<string, number>();
  for (const { provider, on } of data) {
    counts.set(provider, (counts.get(provider) ?? 0) + Number(on));
  }
  return {
    port: target.port,
    providers: Array.from(counts, ([id, enabled]) => ({ id, enabled })),
  };
}

export function providers(_input?: unknown, context?: ActionContext) {
  return summary(false, context);
}

export function refresh(_input?: unknown, context?: ActionContext) {
  return summary(true, context);
}

export async function accounts(input: unknown = {}, context?: ActionContext) {
  const filter = v.safeParse(accountFilter, input);
  if (!filter.success) {
    throw new Error("Magpie accounts：只能按非空的 provider 字符串筛选");
  }
  const { provider } = filter.output;
  const signal = timedSignal(context?.signal);
  const target = await readGateway(signal, magpieSettings());
  const data = await routes(target, false, signal);
  const accounts = data
    .filter(row => provider === undefined || row.provider === provider)
    .map(row => ({
      provider: row.provider,
      on: row.on,
      account: row.on ? alias(row) : null,
    }));
  return { port: target.port, accounts };
}
