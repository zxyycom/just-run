import assert from "node:assert/strict";
import { readProjectDefinition } from "../../project/manifest.ts";
import { object } from "../../../packages/runtime/core/model.ts";
import { commandTree, runStructuredCommand } from "../../project/loader.ts";

export async function commands(file: string, name: string, ...mount: string[]) {
  const cli = await commandTree(await readProjectDefinition(file), name);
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
