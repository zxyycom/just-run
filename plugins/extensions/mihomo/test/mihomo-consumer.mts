import { connectionReader, mixedPort, readController, withProcessEvidence } from "@just-run/mihomo/observe.mjs";
import {
  leafDelay, queryExit, queryExitWithVerification, verifyConnection,
  type ConnectionEvidence, type ExitVerification, type OriginalConnection, type VerificationOptions,
} from "@just-run/mihomo/measure.mjs";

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

const checks: VerificationOptions = { timeoutMs: 6000, authorize: () => true };
const original: OriginalConnection = {
  socket: {
    encrypted: true, authorized: true, servername: "unit.example", destroyed: false, readable: true, writable: true,
    localAddress: "::1", localPort: 42001, remoteAddress: "::1", remotePort: port,
  },
  proxyPort: port, host: "unit.example", port: 8443, startedAt: Date.now(),
};
const evidence: ConnectionEvidence | null = await verifyConnection(original, signal, checks);
if (evidence?.chains.join(",") !== "own,group") throw Error("unexpected attribution");

const strict: ExitVerification = { ...checks, allow: proof => proof?.chains.join(",") === "exit,group" };
if (await queryExitWithVerification(port, signal, strict) !== "FixtureExit") throw Error("unexpected verified response");
