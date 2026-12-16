import { authorCommand } from "../src/build.ts";

console.log(JSON.stringify(await authorCommand("jr.yaml", "build", process.argv.slice(2))));
