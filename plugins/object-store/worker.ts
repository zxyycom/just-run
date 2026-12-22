import { json } from "node:stream/consumers";
import { localBatch, localPaths, type Operation } from "./local.ts";
import { objects, prepareObjects, signLinks, verifyReferences } from "./objects.ts";
import { BindingError, bindR2, MissingObjectError, objectProfile, type Reader, type Store } from "./r2.ts";
import { references } from "./references.ts";
import { destination } from "./settings.ts";

function parse(mode: Operation, input: unknown) {
  const target = destination(process.env);
  if (mode === "put") return { target, batch: objects(localPaths(input, process.env.OBJECT_STORE_ROOT)) };
  if (mode === "resolve" || (mode === "url" && input && typeof input === "object" && "objects" in input)) {
    return { target, refs: references(input, target) };
  }
  return { target, batch: prepareObjects(localBatch(input, process.env.OBJECT_STORE_ROOT)) };
}

function isOperation(mode: string | undefined): mode is Operation {
  return mode === "put" || mode === "prepare" || mode === "resolve" || mode === "url";
}

async function run(mode: string | undefined) {
  if (!isOperation(mode)) {
    process.exitCode = 2;
    return;
  }
  let job: ReturnType<typeof parse>;
  try {
    job = parse(mode, await json(process.stdin));
  } catch {
    process.exitCode = 2;
    return;
  }
  const { target, refs, batch } = job;
  const signal = AbortSignal.timeout(60_000);
  let pending: Promise<ReturnType<typeof bindR2>> | undefined;
  function open() {
    return pending ??= objectProfile(target).then(profile => bindR2(target, profile, fetch))
      .catch(() => { throw new BindingError(); });
  }
  const remote: Reader & Pick<Store, "confirm"> = {
    inspect: async (...args) => (await open()).inspect(...args),
    confirm: async (...args) => (await open()).confirm(...args),
  };
  try {
    if (refs) {
      const client = mode === "url" ? await open() : undefined;
      const result = await verifyReferences(refs, remote, signal, target);
      if (client) {
        console.log(signLinks(refs.map(ref => ref.sha256), client, signal).join("\n"));
      } else {
        console.log(JSON.stringify(result));
      }
    } else if (mode === "url") {
      console.log((await batch.links(await open(), signal, target)).join("\n"));
    } else {
      const stats = await batch.prepare(remote, signal, target);
      console.log(JSON.stringify({ ...stats, objects: batch.describe(target) }));
    }
  } catch (error) {
    process.exitCode = error instanceof BindingError ? 3 : error instanceof MissingObjectError ? 5 : 4;
  }
}

await run(process.argv[2]);
