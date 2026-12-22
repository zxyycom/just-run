import { json } from "node:stream/consumers";
import { localBatch, localPaths, type Operation } from "./local.ts";
import { linkReferences, objects, prepareObjects, verifyReferences } from "./objects.ts";
import { BindingError, bindR2, MissingObjectError, objectProfile, type Reader, type Store } from "./r2.ts";
import { FileInputError } from "./originals.ts";
import { references } from "./references.ts";
import { destination } from "./settings.ts";

function parse(mode: Operation, input: unknown) {
  const target = destination(process.env);
  if (mode === "put") return { target, batch: objects(localPaths(input, process.env.OBJECT_STORE_ROOT)) };
  if (mode === "resolve" || mode === "url") {
    return { target, refs: references(input, target) };
  }
  return { target, batch: prepareObjects(localBatch(input, process.env)) };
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
  } catch (error) {
    // 只传递由本地预检生成的固定诊断，不回显输入、路径或依赖的原始异常。
    if (error instanceof FileInputError) console.log(JSON.stringify({ inputError: error.message }));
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
    if (refs && mode === "url") {
      console.log((await linkReferences(refs, await open(), signal, target)).join("\n"));
    } else if (refs) {
      console.log(JSON.stringify(await verifyReferences(refs, remote, signal, target)));
    } else {
      const stats = await batch.prepare(remote, signal, target);
      console.log(JSON.stringify({ ...stats, objects: batch.describe(target) }));
    }
  } catch (error) {
    process.exitCode = error instanceof BindingError ? 3 : error instanceof MissingObjectError ? 5 : 4;
  }
}

await run(process.argv[2]);
