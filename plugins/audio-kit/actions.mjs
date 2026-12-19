import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";

const worker = fileURLToPath(new URL("./audio.py", import.meta.url));

async function run(action, input, ctx) {
  const stdin = input.request === "-" ? await text(process.stdin) : undefined;
  const python = process.env.AUDIO_KIT_PYTHON || (process.platform === "win32" ? "python" : "python3");
  const payload = JSON.stringify({input, stdin});
  return new Promise((resolve, reject) => {
    const child = execFile(python,
      ["-B", "-X", "utf8", worker, action], {windowsHide: true, signal: ctx?.signal, maxBuffer: 4 * 1024 * 1024},
      (error, stdout, stderr) => {
        if (error) return reject(new Error("audio " + action + "：" + (stderr.trim() || error.message)));
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error("audio " + action + "：Python 未返回有效 JSON"));
        }
      });
    child.stdin.on("error", error => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.stdin.end(payload);
  });
}

export const clip = (input, ctx) => run("clip", input, ctx);
export const tracks = (input, ctx) => run("tracks", input, ctx);

export async function measure(input, ctx) {
  if (input.contact && Object.keys(input.contact).some(key => key.startsWith("$"))) {
    input = {...input, contact: await ctx.call(input.contact)};
  }
  return run("measure", input, ctx);
}
