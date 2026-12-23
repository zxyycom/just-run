import assert from "node:assert/strict";
import { json, offline } from "./mihomo-fixture.ts";

const io = offline();
const mode = process.env.SAMPLE;
Object.defineProperty(process, "platform", { value: "win32" });
io.respond = path => {
  if (mode === "denied") return json({ error: "FixtureDenied" }, 403);
  if (path === "/providers/proxies") return json({ providers: {} });
  if (path === "/proxies") return json({ proxies: {} });
  if (path === "/configs") return json({ "mixed-port": 1234 });
  return json({ connections: [{ id: "FixtureID" }, {}], uploadTotal: 0, downloadTotal: mode === "plain" ? 9 : null });
};
process.on("exit", () => {
  const paths = mode === "plain" ? ["/providers/proxies", "/proxies", "/connections", "/connections", "/configs"]
    : mode === "none" ? [] : ["/connections"];
  assert.deepEqual(io.requests, paths.map(path => "GET " + path + " HTTP/1.1"));
  assert.equal(io.unexpected, 0);
  assert.equal(io.identities, mode === "plain" ? 3 : paths.length);
});
