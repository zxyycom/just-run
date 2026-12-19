// 独立插件随包携带。源：plugins/native-process/python.mjs，见 docs/native-processes.md。
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

function once({ python, args, maxBuffer, failure }, packet, signal) {
  const body = JSON.stringify(packet);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = execFile(python, args, { windowsHide: true, signal, maxBuffer }, (err, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason);
      if (err) return reject(failure(err.code, stderr, err));
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(failure(0, stderr));
      }
    });
    child.stdin.on("error", err => {
      if (err.code !== "EPIPE") reject(failure(err.code, "", err));
    });
    child.stdin.end(body);
  });
}

// 只替换进程传输，槽位和部分结果仍走同一动作。
export function pythonAction({ kit, entry, action, op, wrap = run => run }) {
  const env = kit.toUpperCase() + "_KIT_PYTHON";
  const label = kit + (action ? " " + action + "：" : op ? " " + op + ": " : ": ");
  const script = fileURLToPath(entry);
  function failure(code, stderr, cause) {
    const reason = code === "ENOENT" ? "找不到 Python 解释器，请配置 " + env
      : code === 0 ? (op ? "Python 未返回合法 JSON" : "Python 未返回有效 JSON")
      : stderr.trim() || cause?.message || "Python 退出码 " + code;
    return Object.assign(new Error(label + reason, { cause }), {
      exitCode: typeof code === "number" ? code : undefined, stderr,
    });
  }
  function command(worker) {
    const python = process.env[env] || (process.platform === "win32" ? "python" : "python3");
    const args = ["-B", "-X", "utf8", ...(worker ? [worker] : []), script, ...(action ? [action] : [])];
    return { python, args, label, maxBuffer: (op ? 16 : 4) * 1024 * 1024, failure };
  }
  function bind(send) {
    const invoke = wrap(async (input, ctx) => send({ op, input }, ctx?.signal));
    return async (input, ctx) => {
      ctx?.signal?.throwIfAborted();
      if (input.request === "-") throw new Error(label + "request 为 - 时须由 CLI 读取标准输入，动作请传参数对象或文件路径");
      return invoke(input, ctx);
    };
  }
  // CLI 已读取文档并定位 baseDir。业务数据不能再次读请求文件或执行 JR 槽位。
  async function document(input, ctx) {
    if (Object.hasOwn(input, "request")) throw new Error(label + "请求文档内不能再指定 request");
    return once(command(), { op, input }, ctx?.signal);
  }
  return Object.assign(bind((packet, signal) => once(command(), packet, signal)), { command, bindPython: bind, document });
}
