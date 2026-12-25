import { once } from "node:events";
import { copyFile, cp, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHost, readHostConfig } from "../../plugins/just-run/service/host/host.ts";
import type { Host } from "../support/host.ts";

// 每个进程同时只搭一个现场：宿主和合成动作共用进程环境。
export async function prepareOrders() {
  await using cleanup = new AsyncDisposableStack();
  const dir = cleanup.use(await mkdtempDisposable(join(tmpdir(), "jr-orders-")));
  const file = (name: string) => join(dir.path, name);
  const home = process.env.JR_HOME;
  process.env.JR_HOME = file("home");
  cleanup.defer(() => {
    if (home === undefined) delete process.env.JR_HOME;
    else process.env.JR_HOME = home;
  });
  const history = () => readFile(file("sent"), "utf8");
  await writeFile(file("sent"), "");
  await copyFile(new URL("./persistence.mjs", import.meta.url), file("job.mjs"));
  await writeFile(file("host.json"), JSON.stringify({
    state: "state", log: "events",
    init: { limits: { cpu: 1 }, plugins: { job: { module: "./job.mjs", uses: { cpu: 1 } } } },
  }));
  const config = await readHostConfig(file("host.json"));
  const captured = { ...config, state: file("crash"), log: file("other-events") };

  async function withHost<T>(run: (host: Host) => Promise<T>, source = config) {
    const host = await openHost(source);
    try {
      return await run(host);
    } finally {
      await host.close();
    }
  }
  // 正常关闭会写完整快照。在没有新写入的间隙复制主文件和增量，另作中断现场。
  async function capture() {
    await cp(config.state, captured.state);
    await cp(config.state + ".journal", captured.state + ".journal", { recursive: true });
  }
  function reopen<T>(run: (host: Host) => Promise<T>) {
    return withHost(run, captured);
  }
  function interrupt(pages: [number, ...number[]]) {
    const id = "B";
    const request = { run: { $job: { id: "b", pages } } };
    return withHost(async host => {
      const cancel = new AbortController();
      try {
        const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)]);
        const saved = once(process, "jr-persistence-saved", { signal });
        const [[progress], receipt] = await Promise.all([saved, host.submit(id, request)]);
        // 插件保存进度后停在等待关机处。
        await capture();
        return { id, request, progress, submissionId: receipt.submissionId };
      } finally {
        cancel.abort();
      }
    });
  }
  return Object.assign(cleanup.move(), { file, config, captured, history, withHost, capture, interrupt, reopen });
}
