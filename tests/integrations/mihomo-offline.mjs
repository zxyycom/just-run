import assert from "node:assert/strict";
import { json, offline } from "./mihomo-fixture.ts";

const io = offline();
Object.defineProperty(process, "platform", { value: "win32" });
const mode = process.env.SAMPLE;
io.respond = path => {
  if (mode === "denied") return json({ error: "FixtureDenied" }, 403);
  if (path === "/providers/proxies") return json({ providers: {} });
  if (path === "/proxies") return json({ proxies: {} });
  if (path === "/configs") return json({ "mixed-port": 1234 });
  if (path !== "/connections") throw Error("unexpected request");
  return json({ connections: [{ id: "FixtureID" }, {}], uploadTotal: 0, downloadTotal: mode === "plain" ? 9 : null });
};
process.on("exit", () => {
  const paths = mode === "plain" ? ["/providers/proxies", "/proxies", "/connections", "/connections", "/configs"]
    : mode === "none" ? [] : ["/connections"];
  try {
    io.verify();
    assert.deepEqual(io.requests, paths.map(path => "GET " + path + " HTTP/1.1"));
    assert.equal(io.identities, mode === "plain" ? 3 : paths.length);
  } catch (error) {
    // CLI 拒绝输入或访问时本来就退出 1，夹具失败必须另报。
    console.error(error);
    process.exitCode = 70;
  }
});
