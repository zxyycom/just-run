import { randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { appendFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createBlobs, MissingBlob } from "./state/blobs.ts";
import { endpoint, localCredentials, tokenFrom } from "./client.ts";
import { executionControl, validId } from "./host/control.ts";
import { batchEvents } from "@just-run/remote/protocol";
import { queueVersion } from "./host/queue.ts";
import { idleGuard, openHost, readHostConfig } from "./host/host.ts";
import { idleTimeout } from "./instances.ts";
import type { TriggerClock } from "@just-run/execution/triggers";
import { object, type Json } from "@just-run/contracts/values";
import { maxDocumentBytes, parseRequest } from "@just-run/dsl/document";

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

type Principal = "admin" | "user" | { source: string; object: string };

function permissions(auth: unknown, local?: string): (req: IncomingMessage) => Principal {
  if (auth === undefined) return (req: IncomingMessage) => {
    if (req.headers.authorization !== undefined || req.headers.forwarded !== undefined ||
        req.headers["x-forwarded-for"] !== undefined) {
      fail(403, "未配置外部授权，仅允许本机直接访问");
    }
    return "admin";
  };
  if (!object(auth) || Object.keys(auth).some(key => !["local", "tokenEnv", "adminTokenEnv", "reporters"].includes(key))
      || ("local" in auth && !local) || ("reporters" in auth && !Array.isArray(auth.reporters))) {
    throw new Error("auth 只接受 local: true、tokenEnv、adminTokenEnv 和 reporters 数组");
  }
  const grants = new Map<string, Principal>();
  function grant(token: string | undefined, principal: Principal) {
    if (!token) return;
    if (grants.has(token)) throw new Error("各身份的授权凭据必须不同");
    grants.set(token, principal);
  }
  grant(local, "admin");
  grant(tokenFrom(auth.tokenEnv), "user");
  grant(tokenFrom(auth.adminTokenEnv), "admin");
  if (Array.isArray(auth.reporters)) {
    for (const reporter of auth.reporters) {
      if (!object(reporter) || Object.keys(reporter).length !== 3 || typeof reporter.tokenEnv !== "string" ||
          typeof reporter.source !== "string" || !reporter.source.trim() || reporter.source.trim() !== reporter.source ||
          typeof reporter.object !== "string" || !reporter.object.trim() || reporter.object.trim() !== reporter.object) {
        throw new Error("auth.reporters 每项需要 tokenEnv、source 和 object");
      }
      grant(tokenFrom(reporter.tokenEnv), { source: reporter.source, object: reporter.object });
    }
  }
  if (!grants.size) throw new Error("auth 需要至少一个有效身份");
  return (req: IncomingMessage) => {
    // Node 的 headers.authorization 只保留第一项，不能让重复凭据选择身份。
    const values = req.headersDistinct.authorization;
    if (values?.length !== 1) fail(401, "需要唯一的 Just Run 授权");
    const header = Buffer.from(values[0]);
    for (const [token, principal] of grants) {
      const expected = Buffer.from("Bearer " + token);
      if (header.length === expected.length && timingSafeEqual(header, expected)) return principal;
    }
    fail(401, "需要有效的 Just Run 授权");
  };
}

async function body(req: IncomingMessage): Promise<Json> {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    fail(415, "需要 application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxDocumentBytes) fail(413, "请求超过 1 MiB");
    chunks.push(chunk);
  }
  try {
    return parseRequest(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)), "json");
  } catch {
    fail(400, "需要有效、无重复键的 JSON 请求");
  }
}

function page(params: URLSearchParams, name: string, fallback: number, min: number, max: number) {
  const value = params.get(name);
  if (value === null) return fallback;
  if (params.getAll(name).length > 1 || !/^\d+$/.test(value) || +value < min || +value > max) {
    fail(400, name + " 分页参数无效");
  }
  return +value;
}

function send(res: ServerResponse, status: number, value: unknown) {
  const data = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(data);
}

type Launch = { onDemand: boolean; name?: string; version?: string; entry?: string; clock?: TriggerClock };

// 先独占端口，再让宿主锁定并读取状态。并发连接等待同一个初始化结果。
export async function serve(configPath: string, launch?: Launch) {
  const settings = await readHostConfig(configPath);
  const { config, state, log } = settings;
  const timeout = idleTimeout(config.idleTimeoutMs);
  if (launch?.onDemand && (timeout === undefined || config.autoStart !== true)) {
    throw new Error(configPath + "：未授权按需启动与空闲退出，请重新核对配置");
  }
  if (typeof config.listen !== "string") throw new Error("服务配置需要 listen 地址");
  const url = endpoint(config.listen, true);
  const configAuth = config.auth;
  const instance = randomUUID();
  const local = object(configAuth) && configAuth.local === true ? await localCredentials(configPath, state, url) : undefined;
  const authorize = permissions(configAuth, local?.(instance));
  if (config.allowAttach !== undefined && typeof config.allowAttach !== "boolean") {
    throw new Error("allowAttach 需要布尔值");
  }
  const blobs = createBlobs(join(dirname(state), "blobs"));
  const server = createServer(handle);
  const ready = Promise.withResolvers<Awaited<ReturnType<typeof openHost>>>();
  let closing: Promise<void> | undefined;
  let retiring: Promise<void> | undefined;
  let retirementFailed = false;
  const idle = launch?.onDemand && timeout !== undefined ? idleGuard(timeout, expire, launch.clock) : undefined;

  function disconnect() {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    server.close();
  }

  function expire() {
    // 设置门闩与请求取得 hold 都在第一次 await 前。只排空已受理的响应，不强制断开套接字。
    retiring = ready.promise.then(host => host.retire()).then(disconnect, () => {
      retirementFailed = true;
      if (!idle?.inspect().blockers.includes("checkpoint-failed")) idle?.block("release-failed", true);
      console.error("Just Run 空闲退出失败，已保留实例，请核对检查点与插件释放状态");
    });
  }

  function close() {
    closing ??= (async () => {
      idle?.close();
      if (retiring) {
        await retiring;
        if (!retirementFailed) return;
      }
      disconnect();
      const host = await ready.promise;
      await host.close();
    })();
    return closing;
  }

  function stop() {
    close().catch(() => {
      console.error("Just Run 关闭失败，请检查状态文件");
      process.exitCode = 1;
    });
  }

  async function route(req: IncomingMessage, res: ServerResponse, accept: (transfer: boolean) => void) {
    if (closing) fail(503, "调度器正在关闭");
    if (req.headers.origin !== undefined || (!configAuth && req.headers.host !== url.host)) {
      fail(403, "入口不允许浏览器或非本机访问");
    }
    const method = req.method;
    const path = req.url?.split("?")[0] ?? "";
    const health = method === "GET" && path === "/health";
    // 旧客户端不带此头；带了就必须属于本次进程，在读入正文或派发前拒绝错投。
    const expected = req.headers["x-just-run-instance"];
    if (expected !== undefined && expected !== instance) fail(412, "Just Run 服务实例已变化，请核对原服务");
    const challenge = req.headers["x-just-run-challenge"];
    if (local && health && typeof challenge === "string" && /^[a-f0-9-]{36}$/.test(challenge)) {
      res.setHeader("X-Just-Run-Proof", local(instance, challenge));
    }
    const principal = authorize(req);
    const admin = principal === "admin";
    if (!health && retiring && !(retirementFailed && admin && path === "/shutdown")) {
      res.setHeader("Connection", "close");
      send(res, 503, { reconnect: true, error: retirementFailed
        ? "空闲退出失败，未受理；请管理员检查原实例" : "宿主正在空闲退出，未受理；请重新连接原实例" });
      return;
    }
    if (!health && path !== "/shutdown") accept(path.startsWith("/blobs/"));
    const host = await ready.promise;
    const requireAdmin = () => { if (!admin) fail(403, "需要管理权限"); };

    if (health) return { service: "just-run", version: 1, executionControl, queueVersion, batchEvents, instance, admin,
      ...(admin && local && launch?.entry && { host: { entry: launch.entry, version: launch.version, name: launch.name, pid: process.pid } }),
      ...(admin && idle && { idle: { ...idle.inspect(), ...(retiring && { reason: retirementFailed ? "failed" : "idle" }) } }) };
    const action = /^\/manage\/([a-z][a-z0-9-]*)$/.exec(path);
    if (typeof principal === "object") {
      const op = action?.[1];
      if (method !== "POST" || (op !== "observe" && op !== "event")) fail(403, "只允许上报观测值和事件");
      const input = await body(req);
      if (!object(input) || input.source !== principal.source || input.object !== principal.object) {
        fail(403, "未经授权的上报来源或对象");
      }
      return host.report(op, input);
    }
    if (method === "GET" && path === "/slots") {
      const slots = await host.slots();
      if (req.headers["x-just-run-slots"] === "opaque") return slots;
      // 旧客户端只认识数组。隐藏不能正确展开的动作，而不是让整张表失效。
      return Object.fromEntries(Object.entries(slots).filter(([, value]) => Array.isArray(value)));
    }
    if (method === "GET" && path === "/jobs") {
      const params = new URL(req.url!, url).searchParams;
      if (params.getAll("at").length > 1) fail(400, "at 只能指定一次");
      return host.list(page(params, "offset", 0, 0, Number.MAX_SAFE_INTEGER), page(params, "limit", 50, 1, 100),
        params.get("at") ?? undefined);
    }
    if (method === "GET" && path === "/batch-events") {
      const params = new URL(req.url!, url).searchParams;
      if (!params.size) return host.batchEventTail();
      for (const key of params.keys()) {
        if (!["after", "until", "limit"].includes(key) || params.getAll(key).length !== 1) {
          fail(400, "批次事件查询只接受各一个 after、until 和 limit");
        }
      }
      return host.batchEvents({ after: params.get("after") ?? fail(400, "批次事件续读需要 after"),
        until: params.get("until") ?? undefined, limit: page(params, "limit", 50, 1, 100) });
    }
    if (method === "POST" && path === "/executions/query") {
      const input = await body(req);
      if (!object(input) || Object.keys(input).length !== 1 || !("executionIds" in input)) {
        fail(400, "查询只接受 executionIds");
      }
      return host.queryExecutions(input.executionIds);
    }
    const control = /^\/controls\/([^/]+)$/.exec(path);
    if (control) {
      const id = control[1];
      if (!validId(id)) fail(400, "操作号格式错误");
      if (method === "GET") return host.queryControl(id);
      if (method === "PUT") {
        const input = await body(req);
        if (!object(input) || "id" in input) fail(400, "控制参数只接受 op 和 executionIds");
        return host.controlExecutions({ id, ...input });
      }
    }
    const job = /^\/jobs\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    if (job) {
      const [, id, op] = job;
      if (!validId(id)) fail(400, "提交号格式错误");
      if (!op && method === "GET") return await host.query(id);
      if (!op && method === "PUT") return await host.submit(id, await body(req));
      if (op === "held" && method === "PUT") return await host.submitHeld(id, await body(req));
      if (method === "POST" && (op === "pause" || op === "resume" || op === "stop" || op === "rerun" || op === "cleanup")) {
        if (op === "cleanup") requireAdmin();
        const input = await body(req);
        if (!object(input) || Object.keys(input).some(key => key !== "item") ||
            ("item" in input && (typeof input.item !== "string" || !input.item.trim()))) {
          fail(400, "控制参数只允许可选的非空 item");
        }
        return await host.control(id, op, typeof input.item === "string" ? input.item : undefined);
      }
    }
    if (method === "POST" && action) {
      requireAdmin();
      if (!configAuth && config.allowAttach !== true &&
          ["preview-attach", "attach", "detach", "subscribe", "unsubscribe"].includes(action[1])) {
        fail(403, "管理项目和订阅需要 auth；仅受信单机环境可显式配置 allowAttach: true");
      }
      return await host.manage(action[1], await body(req));
    }
    if (method === "POST" && path === "/shutdown") {
      requireAdmin();
      res.setHeader("Connection", "close");
      await close();
      return { closed: true };
    }
    const file = /^\/blobs\/([a-f0-9]{64})$/.exec(path);
    if (file) {
      const digest = file[1];
      if (method === "PUT") return await blobs.put(digest, req.iterator({ destroyOnReturn: false }));
      if (method === "HEAD") {
        res.writeHead(await blobs.has(digest) ? 200 : 404).end();
        return;
      }
      if (method === "GET") {
        const source = await blobs.get(digest).catch((error: unknown) => {
          if (error instanceof MissingBlob) fail(404, error.message);
          throw error;
        });
        try {
          res.writeHead(200, { "Content-Type": "application/octet-stream" });
          await pipeline(source, res);
        } finally {
          // 校验期间客户端可能已断开，pipeline 未必接管了下载流。
          source.destroy();
        }
        return;
      }
    }
    fail(404, "没有对应的 Just Run 接口");
  }

  function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("X-Just-Run", "1");
    res.setHeader("X-Just-Run-Instance", instance);
    res.setHeader("Cache-Control", "no-store");
    res.on("finish", () => {
      // 仅记录固定类别和状态，不写路径、请求体、凭据、插件异常或返回值。
      const category = /^\/(health|slots|jobs|batch-events|controls|executions|manage|shutdown|blobs)(?:\/|\?|$)/.exec(req.url ?? "")?.[1] ?? "other";
      const line = JSON.stringify({ at: new Date(), category, method: req.method, status: res.statusCode }) + "\n";
      console.error(line.trimEnd());
      if (log) void appendFile(log, line, { mode: 0o600 }).catch(() => console.error("Just Run：写入访问日志失败"));
    });
    let release: (() => void) | undefined;
    route(req, res, transfer => {
      release = idle?.hold(transfer ? "transfer" : "request");
    }).then(result => {
      if (!res.headersSent) send(res, 200, result ?? null);
    }).catch((error: unknown) => {
      if (res.headersSent) return res.destroy();
      const status = object(error) && typeof error.statusCode === "number" &&
        error.statusCode >= 400 && error.statusCode <= 599 ? error.statusCode : 500;
      const message = status < 500 && error instanceof Error ? error.message : "调度器处理失败，请检查服务状态";
      send(res, status, { error: message });
    }).finally(() => {
      // 路由结束后再归还。断连可能早于业务处理完成，流式响应也可能仍在发送。
      if (!release) return;
      if (res.writableFinished || res.destroyed) release();
      else res.once("close", release);
    });
  }

  server.listen({ host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80), exclusive: true });
  await once(server, "listening");
  ready.resolve(openHost(settings, undefined, idle));
  try {
    await ready.promise;
  } catch (error) {
    server.close();
    throw error;
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  idle?.block("startup", false);
  return {
    instance, close,
    // 手动关闭时监听端口可先于状态锁释放。closed 同时等待这两项，便于安全接续。
    closed: once(server, "close").then(() => closing?.catch(() => {})),
    // 装配方在借出实例或保留进程内引用前取得，实际归还或交接后解除。
    hold(reason: "borrow" | "memory") {
      if (closing || retiring) fail(503, "宿主正在关闭，请重新连接");
      return idle?.hold(reason) ?? (() => {});
    },
  };
}

// 与前台命令共用同一启动实现。端口竞争交由父进程重新探测和鉴权。
export async function runServiceChild(config: string, launch?: Launch) {
  if (!process.send) throw new Error("调度器子进程需要 IPC");
  try {
    await serve(config, launch);
    process.send("ready");
  } catch (error) {
    if (object(error) && error.code === "EADDRINUSE") {
      process.send("occupied");
      return;
    }
    process.exitCode = 1;
    process.send({ error: error instanceof Error ? error.message : "调度器启动失败" });
  }
}
