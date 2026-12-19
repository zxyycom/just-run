import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./plot.py", import.meta.url));

async function render(input, signal) {
  const stdin = input.request === "-" ? await text(process.stdin) : undefined;
  const python = process.env.PLOT_KIT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  return new Promise((resolve, reject) => {
    const child = execFile(python, ["-B", "-X", "utf8", worker], {
      windowsHide: true, signal, maxBuffer: 4 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(new Error("plot: " + (stderr.trim() || err.message)));
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error("plot: Python 未返回有效 JSON"));
      }
    });
    child.stdin.on("error", err => {
      if (err.code !== "EPIPE") reject(err);
    });
    child.stdin.end(JSON.stringify({input, stdin}));
  });
}

export default async function plot({source, ...options}, ctx) {
  const signal = ctx?.signal;
  if (source === undefined) return render(options, signal);
  const data = await ctx.call(source);
  try {
    return {...await render({...options, data}, signal), data};
  } catch (err) {
    if (signal?.aborted) throw err;
    return {status: "partial", data, error: err.message};
  }
}
