import assert from "node:assert/strict";
import { json, offline } from "./mihomo-fixture.ts";

const io = offline();
Object.defineProperty(process, "platform", { value: "win32" });
const mode = process.env.SAMPLE;
const delayPath = "/proxies/leaf/delay?url=https%3A%2F%2Fprobe.example.org%2F&timeout=4000&expected=200-399";
io.respond = path => {
  if (mode === "denied") return json({ error: "FixtureDenied" }, 403);
  if (path === "/providers/proxies") return json({ providers: {} });
  if (path === "/proxies") return json({ proxies: {} });
  if (path === "/configs") return json({ "mixed-port": 1234 });
  if (path === delayPath) return json({ delay: 27 });
  if (path === "/?format=json") return json("FixtureExit");
  if (path !== "/connections") throw Error("unexpected request");
  const metadata = { process: "FixtureAlpha.exe", processPath: "C:/FixtureDir/FixtureBeta.exe", network: "tcp" };
  return json({ connections: [{ id: "FixtureID", metadata }, {}], uploadTotal: 0, downloadTotal: mode === "plain" ? 9 : null });
};
process.on("exit", () => {
  const observation = ["/providers/proxies", "/proxies", "/connections", "/connections"];
  const paths = mode === "plain" ? [...observation, ...observation, "/configs"]
    : mode === "none" ? [] : ["/connections"];
  const expected = paths.map(path => "GET " + path + " HTTP/1.1");
  if (mode === "plain") expected.push(
    "GET " + delayPath + " HTTP/1.1", "CONNECT api.ipquery.io:443 HTTP/1.1", "GET /?format=json HTTP/1.1",
  );
  try {
    io.verify();
    assert.deepEqual(io.requests, expected);
    assert.equal(io.identities, mode === "plain" ? 6 : paths.length);
    assert.equal(io.tls, mode === "plain" ? 1 : 0);
  } catch (error) {
    // CLI 拒绝输入或访问时本来就退出 1，夹具失败必须另报。
    console.error(error);
    process.exitCode = 70;
  }
});
