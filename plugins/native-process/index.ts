import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { addAbortListener } from "node:events";
import { join } from "node:path";
import type { Context, Json, Quotas } from "@just-run/contracts";

type SelectPython = () => string | Promise<string>;
type Prepare = (includePython: boolean) => Promise<void>;
type Supplement = () => Promise<unknown>;
type Send = (packet: unknown, signal: AbortSignal | undefined, selectPython: SelectPython,
  extra?: { prepare?: Prepare; supplement?: Supplement }) => Promise<unknown>;
type Run = (input: Json, ctx?: Pick<Context, "signal"> & Partial<Pick<Context, "call">>) => Promise<unknown>;
export interface PythonAction {
  command(worker?: string): {
    args: string[]; label: string; maxBuffer: number;
    failure(code: number, stderr: string): Error;
  };
  bindPython(send: Send, queued?: boolean): Run;
}
type Options = { version: string; python?: string; cwd?: string; uses?: Quotas };
type Session = {
  readonly version: string; readonly pid?: number; readonly busy: boolean;
  action: Run; close(): Promise<void>;
};
type Pending = {
  id: number; frame?: Buffer; bytes: number; resolve(value: unknown): void; reject(reason: unknown): void;
  cancel?: Disposable; selectPython?: SelectPython; supplement?: Supplement | "loading";
};
type Worker = {
  child: ChildProcessWithoutNullStreams; pid?: number; retiring: boolean; fault?: string;
};

// 同一份声明可创建独立会话；默认解释器在会话首次交付时固定。
export function pythonBinding(tool: PythonAction, { version, python, cwd = process.cwd(), uses }: Options) {
  if (!version.trim() || (python !== undefined && !python.trim())) throw new Error("需要版本和有效的解释器");
  const command = tool.command(join(import.meta.dirname, "worker.py"));
  return {
    uses,
    create(): Session {
      return serial(tool, command, cwd, version, python);
    },
    stop(instance: Session) { return instance.close(); },
  };
}

function serial(tool: PythonAction, command: ReturnType<PythonAction["command"]>, cwd: string, version: string, python?: string) {
  const { args, label, maxBuffer, failure } = command;
  const waiting = new Set<Pending>();
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  const closed = Promise.withResolvers<void>();
  let closing = false;
  let active = 0;
  let worker: Worker | undefined;
  let selecting: Pending | undefined;
  let current: Pending | undefined;
  let sequence = 0;
  let bytes = 0;

  function lost(sent: boolean, reason: string, exitCode?: number | null, stderr = "") {
    const state = sent ? "结果不明" : "未发送";
    return Object.assign(new Error(label + state + "：" + reason), {
      delivery: sent ? "unknown" : "not-sent", exitCode, stderr,
    });
  }

  function encode(item: Pending, value: unknown) {
    const message = [item.id, value];
    if (typeof item.supplement === "function") message.push("deferred");
    const frame = Buffer.from(JSON.stringify(message) + "\n");
    if (bytes + frame.length > maxBuffer) throw lost(item === current, "Python 请求缓冲已满");
    item.bytes += frame.length;
    bytes += frame.length;
    return frame;
  }

  function finish(item: Pending) {
    item.cancel?.[Symbol.dispose]();
    bytes -= item.bytes;
    if (selecting === item) selecting = undefined;
    if (item === current) current = undefined;
    else waiting.delete(item);
  }

  function failQueue(reason: string, code?: number | null, stderr?: string) {
    for (const item of waiting) {
      finish(item);
      item.reject(lost(false, reason, code, stderr));
    }
  }

  function retire(w: Worker, fault?: string) {
    if (worker !== w || w.retiring) return;
    w.retiring = true;
    w.fault = fault;
    // Windows venv 可能多一层启动器。正常关闭用 EOF；不按协议携带的 PID 发信号。
    w.child.stdin.end();
    if ((current || fault) && w.pid === w.child.pid && w.pid !== undefined) w.child.kill("SIGKILL");
  }

  async function supply(w: Worker, item: Pending, read: Supplement) {
    item.supplement = "loading";
    try {
      const values = await read();
      if (current !== item || w.retiring) return;
      const frame = encode(item, values);
      item.supplement = undefined;
      w.child.stdin.write(frame);
    } catch (error) {
      if (current !== item || w.retiring) return;
      // 进程还在等本项的补充数据，不能把下一项交给它。
      retire(w);
      finish(item);
      item.reject(error);
    }
  }

  function receive(w: Worker, line: string) {
    const result: unknown = JSON.parse(line);
    if (!w.pid) {
      if (!Array.isArray(result) || result.length !== 2 || result[0] !== "ready"
        || !Number.isSafeInteger(result[1]) || result[1] <= 0) throw new Error("无效的就绪响应");
      w.pid = result[1];
    } else {
      const item = current;
      if (typeof item?.supplement === "function" && Array.isArray(result) && result.length === 2
        && result[0] === item.id && result[1] === "fields") {
        void supply(w, item, item.supplement);
        return;
      }
      if (!item || item.supplement === "loading" || !Array.isArray(result) || result.length !== 4 || result[0] !== item.id
        || !Number.isInteger(result[1]) || typeof result[2] !== "string") {
        throw new Error("响应与请求不匹配");
      }
      finish(item);
      if (result[1] === 0) item.resolve(result[3]);
      else item.reject(failure(result[1], result[2]));
    }
    pump();
  }

  function start(python: string) {
    const child = spawn(python, args, { cwd, windowsHide: true });
    const w: Worker = { child, retiring: false };
    worker = w;
    let size = 0;
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", data => { stderr = (stderr + data).slice(-4096); });
    child.on("error", (error: NodeJS.ErrnoException) => retire(w, error.code ?? "无法启动 Python"));
    for (const pipe of [child.stdin, child.stdout, child.stderr]) {
      pipe.on("error", () => retire(w, "Python 管道断开"));
    }
    child.stdout.on("data", (chunk: Buffer) => {
      if (w.retiring) return;
      size += chunk.length;
      if (size > maxBuffer) return retire(w, "Python 响应超限");
      chunks.push(chunk);
      // 每写一帧才允许一条回复；分片只扫描一次，完整后再解码 UTF-8。
      const end = chunk.indexOf(10);
      if (end < 0) return;
      if (end !== chunk.length - 1) return retire(w, "Python 响应多余");
      const frame = Buffer.concat(chunks, size);
      chunks.length = size = 0;
      try {
        receive(w, utf8.decode(frame));
      } catch {
        retire(w, "Python 响应无效或请求号不匹配");
      }
    });
    child.once("close", (code, signal) => {
      worker = undefined;
      const reason = w.fault ?? "Python 退出 " + (signal ?? code);
      if (current) {
        const item = current;
        finish(item);
        item.reject(lost(true, reason, code, stderr));
      }
      // 主动撤销或本项补值失败时，尚未发出的其他请求可以交给新进程。
      if (!w.retiring || w.fault) failQueue(reason, code, w.pid ? "" : stderr);
      pump();
    });
  }

  // 只让队首选择解释器；撤销后下一项可立即接手，旧结果不能覆盖会话。
  async function choose(item: Pending) {
    selecting = item;
    try {
      const selected = await item.selectPython!();
      if (selecting !== item) return;
      python = selected;
      selecting = undefined;
    } catch (error) {
      if (selecting !== item) return;
      finish(item);
      item.reject(error);
    }
    pump();
  }

  function pump() {
    if (current || selecting || worker?.retiring) return;
    if (!waiting.size) {
      if (closing && !active) {
        if (worker) retire(worker);
        else closed.resolve();
      }
      return;
    }
    const next = waiting.values().next().value!;
    if (!next.frame) return;
    if (python === undefined) {
      void choose(next);
      return;
    }
    if (!worker) {
      try { start(python); } catch { failQueue("无法启动 Python"); }
      return;
    }
    if (!worker.pid) return;
    waiting.delete(next);
    current = next;
    next.selectPython = undefined;
    worker.child.stdin.write(next.frame);
    // 写入后不必保留 Buffer，但首帧和补值帧都要计到本项结束。
    next.frame = undefined;
  }

  // 先占队位再异步取业务字段，不能让准备得快的后项抢走解释器选择权。
  async function prepareFrame(item: Pending, packet: unknown, prepare?: Prepare) {
    try {
      if (prepare) {
        await prepare(python === undefined && waiting.size === 1);
        if (!waiting.has(item)) return;
      }
      item.frame = encode(item, packet);
    } catch (error) {
      if (!waiting.has(item)) return;
      finish(item);
      item.reject(error);
    }
    pump();
  }

  const send: Send = async (packet, signal, selectPython, extra) => {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const item: Pending = {
        id: ++sequence, bytes: 0, resolve, reject, selectPython: python === undefined ? selectPython : undefined,
        supplement: extra?.supplement,
      };
      waiting.add(item);
      if (signal) item.cancel = addAbortListener(signal, () => {
        if (item === current) retire(worker!);
        finish(item);
        reject(signal.reason);
        pump();
      });
      void prepareFrame(item, packet, extra?.prepare);
    });
  };

  const run = tool.bindPython(send, true);
  async function action(input: Json, ctx?: Parameters<Run>[1]) {
    // 借用覆盖槽位取数、排队和执行；关闭后不再受理。
    ctx?.signal?.throwIfAborted();
    if (closing) throw lost(false, "环境已关闭");
    if (active >= 64) throw lost(false, "Python 队列已满");
    active++;
    try {
      return await run(input, ctx);
    } finally {
      active--;
      if (closing && !active) pump();
    }
  }

  function close() {
    closing = true;
    pump();
    return closed.promise;
  }
  return {
    version, action, close,
    get pid() { return worker?.pid; },
    get busy() { return active > 0 || !!worker?.retiring; },
  };
}
