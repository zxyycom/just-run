import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import receiptSchema from "../plugins/just-run/service/receipt.schema.json" with { type: "json" };
import { validator } from "../plugins/schema/index.ts";
import { fingerprint } from "./blobs.ts";
import { readDocument } from "./config.ts";
import type { Resolvers } from "./inputs.ts";
import { object, type Json } from "./model.ts";

export function endpoint(address: string, listen = false): URL {
  const invalid = () => new Error("请指定回环地址和端口，远程连接必须使用 HTTPS");
  if (!address || /[\s\\@?#]/.test(address)) throw invalid();
  let url: URL;
  try {
    url = new URL(address.includes("://") ? address : "http://" + address);
  } catch {
    throw invalid();
  }
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  if (url.pathname !== "/" || url.port === "0") throw invalid();
  if (url.protocol === "https:" && !listen) return url;
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(url.hostname)) throw invalid();
  return url;
}

export function tokenFrom(name: unknown) {
  if (name === undefined) return;
  if (typeof name !== "string" || !/^[A-Za-z_]\w*$/.test(name)) throw new Error("授权需要环境变量名");
  const value = process.env[name];
  if (!value || !/^[!-~]+$/.test(value)) throw new Error("授权环境变量未设置或值无效：" + name);
  return value;
}

export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(id);
}

export function checkId(id: string) {
  if (!validId(id)) throw new Error("提交号限 1–128 位字母数字、-、_ 或非首位的点");
}

export function checkDigest(digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error("文件摘要无效");
}

export function checkAction(action: string) {
  if (!/^[a-z][a-z0-9-]*$/.test(action)) throw new Error("无效的管理动作名");
}

export type Connection = {
  connect?: string;
  config?: string;
  tokenEnv?: string;
  start?: boolean;
};

// 不看子进程的控制台输出。只在它完成初始化或报告端口竞争后重新验证服务。
async function start(config: string) {
  const { entry } = await import("../plugins/just-run/service/child.ts");
  const child = spawn(process.execPath, [entry, "--jr-worker", "service", config], {
    windowsHide: true, detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("调度器启动超时，请查询原入口")), 30_000);
      child.once("message", msg => {
        clearTimeout(timeout);
        if (msg === "ready" || msg === "occupied") resolve();
        else reject(new Error(object(msg) && typeof msg.error === "string" ? msg.error : "启动失败"));
      });
      child.once("error", () => {
        clearTimeout(timeout);
        reject(new Error("无法启动调度器进程"));
      });
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error("调度器启动时退出，请检查配置与状态"));
      });
    });
  } finally {
    if (child.connected) child.disconnect();
    child.unref();
  }
}

// 只有旧命令入口传入启动器。单独打包结构化动作时可裁掉启动器及服务端依赖。
export function connect(options: Connection = {}) {
  return openClient(options, options.start ? start : undefined);
}

function protocolError(res: Response, message: string) {
  return Object.assign(new Error("HTTP " + res.status + "：" + message), { statusCode: res.status });
}

export function jobPending(status: Json) {
  return status === "queued" || status === "running";
}

export function jobError(id: string, cause: unknown) {
  if (cause instanceof Error && "id" in cause && cause.id === id) return cause;
  const message = cause instanceof Error ? cause.message : "调度器调用失败";
  const error = Object.assign(new Error("提交号 " + id + "：" + message, { cause }), { id });
  if (object(cause) && typeof cause.statusCode === "number") Object.assign(error, { statusCode: cause.statusCode });
  return error;
}

export async function openClient(options: Omit<Connection, "start"> & { signal?: AbortSignal }, launch?: typeof start) {
  if (options.config !== undefined && options.connect !== undefined) throw new Error("config 与 connect 只能指定一个");
  if (launch && !options.config) throw new Error("--start 必须指定受信 --config");
  const config = options.config !== undefined ? await readDocument(options.config) : undefined;
  if (config !== undefined && (!object(config) || typeof config.listen !== "string")) {
    throw new Error("调度器配置缺少 listen");
  }
  const address = typeof config?.listen === "string" ? config.listen : options.connect ?? "127.0.0.1:7310";
  const url = endpoint(address, config !== undefined);
  const token = tokenFrom(options.tokenEnv);
  if (url.protocol === "https:" && !token) throw new Error("远程连接必须指定 --token-env");
  const authorization = token ? { Authorization: "Bearer " + token } : {};
  async function send(path: string, init: RequestInit = {}, probe = false) {
    let res: Response;
    const timeout = AbortSignal.timeout(path.startsWith("/blobs/") ? 600_000 : 15_000);
    try {
      res = await fetch(url.origin + path, {
        ...init, redirect: "error", signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
        headers: { Connection: "close", ...(!probe && authorization), ...init.headers },
      });
    } catch (cause) {
      const refused = cause instanceof Error && object(cause.cause) && cause.cause.code === "ECONNREFUSED";
      throw Object.assign(new Error(url.origin + (refused ? "：连接被拒绝" : "：连接失败或响应不明，请查询原入口")),
        { refused });
    }
    if (res.headers.get("x-just-run") !== "1") {
      await res.body?.cancel();
      throw protocolError(res, url.origin + "：端口冲突或不兼容的 Just Run 服务");
    }
    return res;
  }

  async function json(res: Response): Promise<Json> {
    const data: unknown = await res.json().catch(() => { throw protocolError(res, "调度器未返回有效 JSON"); });
    if (!res.ok) {
      const message = object(data) && typeof data.error === "string" ? data.error : "调度器请求失败";
      throw protocolError(res, message);
    }
    return data as Json;
  }
  function jsonInit(method: string, value?: Json): RequestInit {
    return value === undefined ? { method } : {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(value),
    };
  }
  async function request(path: string, method = "GET", value?: Json) {
    return json(await send(path, jsonInit(method, value)));
  }
  let response: Response;
  try {
    response = await send("/health", {}, true);
  } catch (error) {
    if (!launch || !options.config || !object(error) || !error.refused) throw error;
    if (object(config?.auth) && (!token ||
        ![tokenFrom(config.auth.tokenEnv), tokenFrom(config.auth.adminTokenEnv)].includes(token))) {
      throw new Error("启动授权不匹配，请指定 --token-env");
    }
    await launch(options.config);
    response = await send("/health", {}, true);
  }
  if (token) {
    await response.body?.cancel();
    response = await send("/health");
  }
  const health = await json(response);
  if (!object(health) || health.service !== "just-run" || health.version !== 1 ||
      typeof health.instance !== "string" || typeof health.admin !== "boolean") {
    throw protocolError(response, "入口不是兼容的 Just Run 调度器");
  }

  function job(id: string) {
    checkId(id);
    return "/jobs/" + id;
  }

  async function upload(digest: string, path: string) {
    checkDigest(digest);
    const route = "/blobs/" + digest;
    const probe = await send(route, { method: "HEAD" });
    if (probe.ok) return;
    if (probe.status !== 404) throw new Error("检查文件失败：HTTP " + probe.status);
    const file = createReadStream(path);
    try {
      const saved = await json(await send(route, {
        method: "PUT", body: Readable.toWeb(file), duplex: "half",
      }));
      if (!object(saved) || saved.sha256 !== digest) throw new Error("上传后摘要不符");
    } finally {
      file.destroy();
    }
  }

  async function download(digest: string, path: string) {
    checkDigest(digest);
    const res = await send("/blobs/" + digest);
    if (!res.ok) await json(res);
    if (!res.body) throw new Error("缺少文件内容");
    // 在同一目录校验后再发布；link 的目标若已存在会失败，不会覆盖已有文件。
    const temp = path + "." + randomUUID() + ".part";
    const output = await open(temp, "wx", 0o600);
    try {
      const saved = await fingerprint(res.body, output).finally(() => output.close());
      if (saved.sha256 !== digest) throw new Error("下载内容摘要不符");
      await link(temp, path);
      return { ...saved, path };
    } finally {
      await unlink(temp);
    }
  }

  // 提交回执也必须在进入等待前核对，不能用下一次成功的查询掩盖错号或缺项。
  async function receipt(id: string, response: Response) {
    const value = await json(response);
    const valid = validator(receiptSchema, "批次回执");
    if (!object(value) || value.id !== id || !valid?.(value)) {
      throw protocolError(response, "调度器返回的回执不完整或提交号不符");
    }
    return value;
  }

  async function submit(id: string, value: Json, inputBase?: string, resolvers?: Resolvers) {
    const path = job(id);
    const response = await send("/slots", { headers: { "X-Just-Run-Slots": "opaque" } });
    const slots = await json(response);
    const { prepareInputs, InvalidSlots } = await import("./inputs.ts");
    try {
      value = await prepareInputs(value, slots, upload, inputBase, resolvers);
      return await receipt(id, await send(path, jsonInit("PUT", value)));
    } catch (error) {
      throw jobError(id, error instanceof InvalidSlots ? protocolError(response, error.message) : error);
    }
  }

  async function query(id: string) {
    return receipt(id, await send(job(id)));
  }
  return {
    health, submit, query, upload, download,
    list: (offset = 0, limit = 50) => request("/jobs?offset=" + offset + "&limit=" + limit),
    async wait(id: string) {
      for (;;) {
        const value = await query(id);
        if (!jobPending(value.status)) return value;
        await delay(250, undefined, { signal: options.signal });
      }
    },
    control(id: string, op: "pause" | "resume" | "stop" | "rerun" | "cleanup", item?: string) {
      return request(job(id) + "/" + op, "POST", item === undefined ? {} : { item });
    },
    manage(action: string, input: Json = {}) {
      checkAction(action);
      return request("/manage/" + action, "POST", input);
    },
    shutdown: () => request("/shutdown", "POST"),
  };
}
