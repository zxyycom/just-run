import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

type FixtureKey = "JR_MAGPIE_GATEWAY" | "JR_MAGPIE_CACHE_DIR" | "TEMP" | "TMPDIR" | "HOME" | "USERPROFILE" | "JR_HOME";

export function override(t: TestContext, key: FixtureKey, value: string) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

export async function workspace(t: TestContext) {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-magpie-"));
  t.after(() => dir.remove());
  const home = join(dir.path, "home");
  await mkdir(home);
  override(t, "HOME", home);
  override(t, "USERPROFILE", home);
  override(t, "JR_HOME", join(dir.path, "jr-home"));
  const file = join(dir.path, "gateway.json");
  override(t, "JR_MAGPIE_GATEWAY", file);
  override(t, "JR_MAGPIE_CACHE_DIR", dir.path);
  const listen = (port: number, host = "127.0.0.1") =>
    writeFile(file, JSON.stringify({ addr: host + ":" + port, pid: 1, started: "test" }));
  return { dir: dir.path, listen };
}

export async function offline(t: TestContext) {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("不应联网"); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const local = await workspace(t);
  await local.listen(3425);
  return local;
}

type Account = { provider: string; on: boolean; pin?: string; label?: string };
type Post = { path: string; port: string; account: string | null; model: string | null; body: unknown };

export async function gateway(
  t: TestContext,
  data: Account[],
  respond: () => Response | Promise<Response>,
  onAccounts?: () => void | Promise<void>,
  onHello?: () => void | Promise<void>,
) {
  const { dir, listen } = await workspace(t);
  await listen(3425);
  const calls: string[] = [];
  const posts: Post[] = [];
  const violations: string[] = [];
  async function query(path: string) {
    if (path === "/api/hello") {
      await onHello?.();
      return Response.json({ name: "magpie", extra: "private" });
    }
    if (path === "/v1/models") return Response.json({ data: [{ id: "sample/model", extra: "private" }] });
    if (path === "/v1/magpie/accounts") {
      await onAccounts?.();
      return Response.json({ data });
    }
    violations.push("未知查询");
    throw new Error("未知查询");
  }

  // fetch 抛错会被通道转换，安全约束由测试结束钩子独立核对。
  t.after(() => assert.deepEqual(violations, []));
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, port, pathname: path } = new URL(request.url);
    calls.push(port + " " + (request.method === "GET" ? path : request.method));
    if (origin !== "http://127.0.0.1:" + port || request.redirect !== "error") violations.push("非回环或允许重定向");
    if (request.method === "GET") return query(path);
    if (request.method !== "POST" || !path.startsWith("/v1/magpie/native/")) {
      violations.push("未知请求");
      throw new Error("未知请求");
    }
    const { headers } = request;
    if (!headers.get("content-type")?.startsWith("application/json")) violations.push("非 JSON");
    const body: unknown = await request.json();
    posts.push({ path, port, account: headers.get("x-magpie-account"), model: headers.get("ai-model-id"), body });
    return respond();
  });
  return { dir, listen, calls, posts };
}
