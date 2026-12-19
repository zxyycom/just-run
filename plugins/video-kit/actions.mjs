import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./video.py", import.meta.url));

async function run(action, input, ctx) {
  const stdin = input.request === "-" ? await text(process.stdin) : undefined;
  const python = process.env.VIDEO_KIT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const payload = JSON.stringify({input, stdin});
  return new Promise((resolve, reject) => {
    const child = execFile(python,
      ["-B", "-X", "utf8", worker, action], {windowsHide: true, signal: ctx?.signal, maxBuffer: 4 * 1024 * 1024},
      (error, stdout, stderr) => {
        if (error) return reject(new Error("video " + action + "：" + (stderr.trim() || error.message)));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("video " + action + "：Python 未返回有效 JSON"));
        }
      });
    child.stdin.on("error", error => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(payload);
  });
}

export const clip = (input, ctx) => run("clip", input, ctx);
export const frames = (input, ctx) => run("frames", input, ctx);
export const scan = (input, ctx) => run("scan", input, ctx);
