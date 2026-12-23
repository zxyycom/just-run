import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";

// 同一进程内串行使用。后登记的宿主等资源先关闭，再还原环境、删除现场。
export async function projectWorkspace(t: TestContext) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const dir = cleanup.use(await mkdtempDisposable(join(tmpdir(), "jr project-")));
  const file = (name: string) => join(dir.path, name);
  const previous = process.env.JR_HOME;
  const home = file("home");
  process.env.JR_HOME = home;
  cleanup.defer(() => {
    if (previous === undefined) delete process.env.JR_HOME;
    else process.env.JR_HOME = previous;
  });
  async function put(name: string, content: unknown) {
    const path = file(name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
    return path;
  }
  return { path: dir.path, home, file, put, cleanup };
}
