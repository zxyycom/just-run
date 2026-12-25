import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { DecisionRequest } from "../src/action.ts";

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
  return { dir: dir.path };
}

export async function offline(t: TestContext) {
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("不应联网"); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  return workspace(t);
}

export async function callbackWorkspace(t: TestContext) {
  const { dir } = await offline(t);
  const root = join(dir, "jr-home");
  const settings = join(dir, ".config/jr/settings");
  const systemOne = join(settings, "@just-run/system-one");
  await mkdir(systemOne, { recursive: true });
  await mkdir(root, { recursive: true });
  const writeValues = (values: object) => writeFile(join(systemOne, "settings.yaml"), JSON.stringify(values));
  const writeProviders = (providers: object) => writeFile(join(settings, ".providers.yaml"), JSON.stringify({ providers }));
  const writeActions = (actions: object) => writeFile(join(root, "jr.yaml"), JSON.stringify({
    name: "fixture", version: "1.0.0", exports: { actions },
  }));
  return { dir, root, systemOne, writeValues, writeProviders, writeActions };
}

export function provider(action: string, field: "via" | "refresh") {
  return { use: "action", with: { action }, allow: [{ plugin: "@just-run/system-one", profile: "default", field }] };
}

export async function recorded<T>(log: string): Promise<T[]> {
  try {
    return (await readFile(log, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function defaultChannel(t: TestContext, reply: object) {
  const { dir, root, writeValues, writeProviders, writeActions } = await callbackWorkspace(t);
  const log = join(dir, "requests.jsonl");
  await writeFile(join(root, "transport.mjs"), `
    import { appendFile } from "node:fs/promises";
    export default async function send(wire) {
      await appendFile(${JSON.stringify(log)}, JSON.stringify(wire) + "\\n");
      return ${JSON.stringify(reply)};
    }
  `);
  await writeActions({ send: { module: "./transport.mjs" } });
  await writeValues({ via: "default-send" });
  await writeProviders({ "default-send": provider("send", "via") });
  return { dir, requests: () => recorded<DecisionRequest>(log) };
}
