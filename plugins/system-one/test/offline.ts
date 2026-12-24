import assert from "node:assert/strict";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

export function override(t: TestContext, key: string, value: string) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

export async function workspace(t: TestContext) {
  const dir = await mkdtempDisposable(join(tmpdir(), "jr-system-one-"));
  t.after(() => dir.remove());
  override(t, "HOME", dir.path);
  override(t, "USERPROFILE", dir.path);
  override(t, "JR_HOME", join(dir.path, "jr-home"));
  override(t, "SYSTEM_ONE_MEDIA_ROOT", dir.path);
  override(t, "SYSTEM_ONE_METRICS_DB", join(dir.path, "metrics.sqlite"));
  override(t, "SYSTEM_ONE_METRICS_DISABLED", "0");
  override(t, "SYSTEM_ONE_AA_SNAPSHOT", "");
  override(t, "SYSTEM_ONE_MODELS_SNAPSHOT", "");
  override(t, "JR_MAGPIE_GATEWAY", join(dir.path, "gateway.json"));
  override(t, "JR_MAGPIE_CACHE_DIR", join(dir.path, "cache"));
  return { dir: dir.path };
}

export async function offline(t: TestContext) {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("不应联网"); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  return workspace(t);
}

type Post = { path: string; account: string | null; model: string | null; body: unknown };

export async function gateway(
  t: TestContext,
  data: { provider: string; on: boolean; pin: string }[],
  respond: () => Response,
) {
  const { dir } = await workspace(t);
  await writeFile(join(dir, "gateway.json"), JSON.stringify({ addr: "127.0.0.1:3425", pid: 1, started: "test" }));
  const calls: string[] = [];
  const posts: Post[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { pathname: path, port } = new URL(request.url);
    calls.push(port + " " + (request.method === "GET" ? path : request.method));
    if (path === "/api/hello") return Response.json({ name: "magpie" });
    if (path === "/v1/magpie/accounts") return Response.json({ data });
    assert.equal(request.method, "POST");
    const { headers } = request;
    const body: unknown = await request.json();
    posts.push({ path, account: headers.get("x-magpie-account"), model: headers.get("ai-model-id"), body });
    return respond();
  });
  return { dir, calls, posts };
}
