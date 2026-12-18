import { createRuntime } from "@just-run/runtime/runtime";

const count = text => text.length;
const jr = createRuntime({ plugins: { count } });
try {
  console.log(await jr.call("count", "hello"));
} finally {
  await jr.close();
}
