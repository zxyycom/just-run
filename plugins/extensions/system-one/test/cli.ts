import assert from "node:assert/strict";
import { readAll } from "../../../declarations/manifest.ts";
import { object } from "../../../contracts/model.ts";
import { commandTree } from "../../../declarations/discovery.ts";
import { runStructuredCommand } from "../../../local/command.ts";

export async function commands(file: string, name: string, ...mount: string[]) {
  const cli = await commandTree(await readAll(file), name);
  const invoke = (...args: string[]) =>
    runStructuredCommand(cli, [...mount, ...args], { invocation: "jr " + name });

  async function query(...args: string[]) {
    const result = await invoke(...args);
    assert.equal(result.exitCode, 0, result.stderr);
    const value: unknown = JSON.parse(result.stdout);
    assert.ok(object(value));
    return value;
  }

  return { invoke, query };
}
