import { json } from "node:stream/consumers";
import type { Operation } from "./local.ts";
import { linkReferences, prepareObjects, verifyReferences } from "./objects.ts";
import { BindingError, bindR2, MissingObjectError, type Reader, type Store } from "./r2.ts";
import { FileInputError, localBatch, localPaths } from "./originals.ts";
import { references } from "./references.ts";
import { destination } from "./settings.ts";

function parse(mode: Operation, input: unknown) {
  const target = destination(process.env);
  if (mode === "resolve" || mode === "url") {
    return { target, refs: references(input, target) };
  }
  const originals = mode === "put" ? localPaths(input, process.env.OBJECT_STORE_ROOT) : localBatch(input, process.env);
  return { target, batch: prepareObjects(originals) };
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
  // 全部命中时 prepare / resolve 无需访问凭据；并发未命中共用一次绑定。
  let pending: ReturnType<typeof bindR2> | undefined;
  function open() {
    return pending ??= bindR2(target);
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
    if (signal.aborted) process.exitCode = 7;
    else if (error instanceof BindingError) process.exitCode = 3;
    else if (error instanceof MissingObjectError) process.exitCode = 5;
    else if (error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR") process.exitCode = 6;
    else process.exitCode = 4;
  }
}

await run(process.argv[2]);
