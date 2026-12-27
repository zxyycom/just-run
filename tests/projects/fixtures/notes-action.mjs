import { callAction } from "@just-run/actions";
import { launcher } from "@just-run/cli/invocation";
import { writeTerminal } from "@just-run/cli/output";
import { runCommand } from "@just-run/cli/tree";

const commands = { "count <text>": { call: "count" } };
const invoke = (target, input) => callAction("jr.yaml", target, input);
writeTerminal(await runCommand("notes", { commands }, process.argv.slice(2), invoke, launcher()));
