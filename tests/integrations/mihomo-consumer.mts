import { connectionReader, mixedPort, readController } from "@just-run/mihomo/observe.mjs";
import { leafDelay, queryExit } from "@just-run/mihomo/measure.mjs";

const snapshot = await readController();
const read = connectionReader();
const id: string | null | undefined = (await read()).connections[0]?.id;
const port: number = await mixedPort();
if (snapshot.connections.uploadTotal !== 0 || id !== "FixtureID" || port !== 1234
  || typeof leafDelay !== "function" || typeof queryExit !== "function") throw Error("unexpected sample");
