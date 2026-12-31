import { connectionReader, mixedPort, readController, withProcessEvidence } from "@just-run/mihomo/observe.mjs";
import { leafDelay, queryExit } from "@just-run/mihomo/measure.mjs";

const snapshot = await readController();
const read = connectionReader();
const id: string | null | undefined = (await read()).connections[0]?.id;
const legacy = snapshot.connections.connections[0].metadata;
if (legacy?.process !== "FixtureAlpha.exe" || legacy.processPath !== null) throw Error("unexpected fallback");

const slow = (await withProcessEvidence.readController()).connections.connections[0];
const fast = (await withProcessEvidence.connectionReader()()).connections[0];
for (const row of [slow, fast]) {
  if (!row?.otherFieldsValid || !row.metadata) throw Error("missing row");
  const { fromProcess, fromPath } = row.metadata;
  if (fromProcess.state !== "present" || fromPath.state !== "present") throw Error("missing names");
  const pair: [string, string] = [fromProcess.name, fromPath.name];
  if (pair[0] !== "FixtureAlpha.exe" || pair[1] !== "FixtureBeta.exe") throw Error("lost conflict");
}
if (slow.metadata?.network !== "tcp" || (fast?.metadata && "network" in fast.metadata)) throw Error("unexpected network");

const port: number = await mixedPort();
if (snapshot.connections.uploadTotal !== 0 || id !== "FixtureID" || port !== 1234) throw Error("unexpected sample");

const signal = new AbortController().signal;
if (await leafDelay("leaf", "https://probe.example.org/", signal) !== 27) throw Error("unexpected delay");
if (await queryExit(port, signal) !== "FixtureExit") throw Error("unexpected exit response");
