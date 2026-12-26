import { launcher } from "@just-run/cli/invocation";
import { writeTerminal } from "@just-run/cli/output";
import { runCommand } from "@just-run/cli/tree";
import { count } from "./text.mjs";

const commands = {
  "count <text>": { call: "count", examples: [{ text: "  Notes  " }] },
};

const invoke = async (_target, input) => count(input);
writeTerminal(await runCommand("notes", { commands }, process.argv.slice(2), invoke, launcher()));
