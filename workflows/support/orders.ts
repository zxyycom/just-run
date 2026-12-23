import { once } from "node:events";
import { copyFile, cp, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { openHost, readHostConfig } from "../../src/host.ts";

type Host = Awaited<ReturnType<typeof openHost>>;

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
  await copyFile(new URL("./persistence.mjs", import.meta.url), file("job.mjs"));
  await writeFile(file("host.json"), JSON.stringify({
    state: "state", log: "events",
    init: { limits: { cpu: 1 }, plugins: { job: { module: "./job.mjs", uses: { cpu: 1 } } } },
  }));
  const config = await readHostConfig(file("host.json"));
  const captured = { ...config, state: file("crash"), log: file("other-events") };

  async function interrupt(pages: [number, ...number[]]) {
    const id = "B";
    const request = { run: { $job: { id: "b", pages } } };
    const host = await openHost(config);
    const cancel = new AbortController();
    try {
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(5000)]);
      const saved = once(process, "jr-persistence-saved", { signal });
      const [[progress], receipt] = await Promise.all([saved, host.submit(id, request)]);
      // 插件保存进度后停在等待关机处。关闭会写完整快照，须在此前复制主文件和增量。
      await cp(config.state, captured.state);
      await cp(config.state + ".journal", captured.state + ".journal", { recursive: true });
      return { id, request, progress, submissionId: receipt.submissionId };
    } finally {
      cancel.abort();
      await host.close();
    }
  }
  async function reopen<T>(run: (host: Host) => Promise<T>) {
    const host = await openHost(captured);
    try {
      return await run(host);
    } finally {
      await host.close();
    }
  }
  return Object.assign(cleanup.move(), { file, config, captured, history, interrupt, reopen });
}

export async function waitForReceipt(host: Host, id: string) {
  const end = Date.now() + 5000;
  for (;;) {
    const view = await host.query(id);
    if (view.status !== "queued" && view.status !== "running") return view;
    if (Date.now() >= end) throw new Error("等待回执超时：" + JSON.stringify(view));
    await delay(5);
  }
}
