import { connectionReader, mixedPort, readController } from "@just-run/mihomo/observe.mjs";
import { leafDelay, queryExit } from "@just-run/mihomo/measure.mjs";

const snapshot = await readController();
const read = connectionReader();
const id: string | null | undefined = (await read()).connections[0]?.id;
const port: number = await mixedPort();
if (snapshot.connections.uploadTotal !== 0 || id !== "FixtureID" || port !== 1234) throw Error("unexpected sample");

const signal = new AbortController().signal;
if (await leafDelay("leaf", "https://probe.example.org/", signal) !== 27) throw Error("unexpected delay");
if (await queryExit(port, signal) !== "FixtureExit") throw Error("unexpected exit response");
