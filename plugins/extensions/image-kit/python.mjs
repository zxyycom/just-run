// 独立插件随包携带。源：plugins/native-process/python.mjs。
import { execFile } from "node:child_process";
import { addAbortListener } from "node:events";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const maxRequestBytes = 1024 * 1024;
const fieldsPrompt = "?".charCodeAt(0);

async function requestText(stream, signal) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  for await (const part of stream) {
    signal?.throwIfAborted();
    const chunk = typeof part === "string" ? Buffer.from(part) : part;
    bytes += chunk.byteLength;
    if (bytes > maxRequestBytes) throw new Error("媒体请求超过 1 MiB");
    text += decoder.decode(chunk, { stream: true });
  }
  if (!bytes) throw new Error("媒体请求为空");
  return text + decoder.decode();
}

async function parseRequest(text, extension) {
  // .json 先核对严格语法。转成普通对象前统一检查重复键、标签和别名。
  if (extension === ".json") {
    try { JSON.parse(text); } catch { throw new Error("媒体请求不是有效的 JSON"); }
  }
  const { parseDocument, visit, isAlias, isMap, isScalar } = await import("yaml");
  const doc = parseDocument(text, { prettyErrors: false, resolveKnownTags: false, uniqueKeys: false });
  if (doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== "1.2" || !isMap(doc.contents)) {
    throw new Error("媒体请求需要单个 YAML 1.2 或 JSON 对象");
  }
  visit(doc, {
    Node(_, node, path) {
      if (path.length > 200 || isAlias(node) || node.anchor || node.tag ||
          (isScalar(node) && typeof node.value === "number" && !Number.isFinite(node.value))) {
        throw new Error("媒体请求过深或含不支持的 YAML 值");
      }
      if (!isMap(node)) return;
      const keys = new Set();
      for (const { key } of node.items) {
        if (!isScalar(key) || typeof key.value !== "string" || keys.has(key.value)) {
          throw new Error("媒体请求的键必须是唯一字符串");
        }
        keys.add(key.value);
      }
    },
  });
  return doc.toJS({ maxAliasCount: 0 });
}

async function readRequest(request, { cli, signal }) {
  if (typeof request !== "string" || !request.trim() || request.includes("\0")) {
    throw new Error("request 需要请求文件路径或 -");
  }
  const file = request === "-" ? undefined : resolve(cli.cwd, request);
  const extension = file ? extname(file).toLowerCase() : ".yaml";
  try {
    if (![".yaml", ".yml", ".json"].includes(extension)) throw new Error("请求文件需要 .yaml、.yml 或 .json 后缀");
    const text = await requestText(file ? createReadStream(file, { signal }) : cli.stdin(), signal);
    const data = await parseRequest(text, extension);
    if (Object.hasOwn(data, "request")) throw new Error("请求文档内不能再指定 request");
    const { baseDir = "." } = data;
    if (typeof baseDir !== "string" || !baseDir.trim() || baseDir.includes("\0")) throw new Error("baseDir 需要非空目录路径");
    data.baseDir = resolve(file ? dirname(file) : cli.cwd, baseDir);
    if (!(await stat(data.baseDir)).isDirectory()) throw new Error("baseDir 不是目录：" + data.baseDir);
    return data;
  } catch (cause) {
    signal?.throwIfAborted();
    throw new Error((file ?? "标准输入") + "：" + cause.message, { cause });
  }
}

function once({ args, maxBuffer, failure }, python, packet, signal, supplement) {
  const body = JSON.stringify(packet);
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const argv = supplement ? [...args, "--deferred"] : args;
    const options = { windowsHide: true, signal, maxBuffer, encoding: "buffer" };
    let phase = supplement ? "prompt" : "result";
    let inputFailure;
    const child = execFile(python, argv, options, (err, stdout, diagnostics) => {
      const supplied = phase === "supplied";
      phase = "closed";
      if (signal?.aborted) return reject(signal.reason);
      if (inputFailure) return reject(inputFailure.error);
      const stderr = diagnostics.toString();
      if (err) return reject(failure(err.code, stderr, err));
      try {
        const json = new TextDecoder("utf-8", { fatal: true }).decode(supplied ? stdout.subarray(1) : stdout);
        resolve(JSON.parse(json));
      } catch {
        reject(failure(0, stderr));
      }
    });
    child.stdin.on("error", err => {
      if (err.code !== "EPIPE") reject(failure(err.code, "", err));
    });
    if (!supplement) return child.stdin.end(body);
    // 只有声明延迟字段的调用允许进程在返回 JSON 前用一个 ? 请求补充。
    child.stdout.on("data", async chunk => {
      if (phase === "closed" || phase === "result" || phase === "supplied" || inputFailure) return;
      if (phase === "prompt" && chunk[0] !== fieldsPrompt) {
        phase = "result";
        return;
      }
      try {
        if (phase !== "prompt" || chunk.length !== 1) throw failure(0, "");
        phase = "loading";
        const fields = await supplement();
        if (phase === "closed" || inputFailure) return;
        signal?.throwIfAborted();
        const line = JSON.stringify(fields) + "\n";
        phase = "supplied";
        child.stdin.end(line);
      } catch (error) {
        if (phase === "closed" || inputFailure) return;
        // 保留取值错误，先用 EOF 解除 Python 的等待，再由进程回调结算。
        inputFailure = { error };
        child.stdin.end();
      }
    });
    child.stdin.write(body + "\n");
  });
}

// 只替换进程传输，槽位和部分结果仍走同一动作。
export function pythonAction({
  kit, entry, action, op, wrap = run => run, prepareDocument = data => data,
  settings, openSettings, pythonEnv = kit.toUpperCase() + "_KIT_PYTHON", packetFields = () => [],
}) {
  const label = kit + (action ? " " + action + "：" : op ? " " + op + ": " : ": ");
  const script = fileURLToPath(entry);
  function failure(code, stderr, cause) {
    const reason = code === "ENOENT" ? "找不到 Python 解释器，请核对 " + (settings || openSettings ? "python 设置或 " : "") + pythonEnv
      : code === 0 ? (op ? "Python 未返回合法 JSON" : "Python 未返回有效 JSON")
      : stderr.trim() || cause?.message || "Python 退出码 " + code;
    return Object.assign(new Error(label + reason, { cause }), {
      exitCode: typeof code === "number" ? code : undefined, stderr,
    });
  }
  function command(worker) {
    const args = ["-B", "-X", "utf8", ...(worker ? [worker] : []), script, ...(action ? [action] : [])];
    return { args, label, maxBuffer: (op ? 16 : 4) * 1024 * 1024, failure };
  }
  function bind(send, queued = false) {
    const run = async (input, ctx, deferredFields) => {
      const signal = ctx?.signal;
      signal?.throwIfAborted();
      let readSettings = settings;
      async function resolveSettings(fields) {
        signal?.throwIfAborted();
        readSettings ??= openSettings();
        const pending = readSettings(fields);
        if (!signal) return pending;
        // 取值动作可能仍在执行；取消本次交付不必等它结束。
        const cancelled = Promise.withResolvers();
        using cancel = addAbortListener(signal, () => cancelled.reject(signal.reason));
        return await Promise.race([pending, cancelled.promise]);
      }
      // 队首可在读取业务字段时一并选择解释器。候补项接手时只补读 python。
      let snapshot;
      const selectPython = async () => {
        const python = settings || openSettings ? (snapshot ?? await resolveSettings(["python"])).python : process.env[pythonEnv];
        return python || (process.platform === "win32" ? "python" : "python3");
      };
      const packet = { op, input };
      if (deferredFields) {
        return send(packet, signal, selectPython, { supplement: () => resolveSettings(deferredFields) });
      }
      const fields = packetFields(input);
      async function prepare(includePython) {
        const values = await resolveSettings(includePython ? ["python", ...fields] : fields);
        signal?.throwIfAborted();
        if (includePython) snapshot = values;
        for (const field of fields) packet[field] = values[field];
      }
      if (fields.length) {
        if (queued) return send(packet, signal, selectPython, { prepare });
        await prepare(true);
      }
      return send(packet, signal, selectPython);
    };
    const invoke = wrap(run);
    return async (input, ctx) => {
      ctx?.signal?.throwIfAborted();
      if (ctx?.cli && Object.hasOwn(input, "request")) {
        if (Object.keys(input).length !== 1) throw new Error(label + "request 不能与其他参数混用");
        // 文档是业务数据，直接交给已选的进程，不经过解释 JR 槽位的 wrap。
        const data = await readRequest(input.request, ctx);
        ctx.signal?.throwIfAborted();
        return run(prepareDocument(data), ctx);
      }
      if (input.request === "-") throw new Error(label + "request 为 - 时须使用媒体命令读取标准输入，动作请传参数对象或文件路径");
      return invoke(input, ctx);
    };
  }
  return Object.assign(bind(async (packet, signal, selectPython, extra) =>
    once(command(), await selectPython(), packet, signal, extra?.supplement)),
    { command, bindPython: bind });
}
