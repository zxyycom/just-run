import { createRuntime, type Runtime } from "@just-run/runtime";

async function countHello(jr: Runtime) {
  return jr.call("count", "hello");
}

const jr = createRuntime({
  plugins: {
    count: {
      schema: { type: "string" }, resultSchema: { type: "integer" },
      default: (text: string) => text.length,
    },
  },
});
try {
  console.log(await countHello(jr));
} finally {
  await jr.close();
}
