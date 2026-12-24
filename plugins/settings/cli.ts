import { command } from "../just-run/terminal.ts";
import type { Scope } from "./contract.ts";
import { findSettings, listSettings } from "./discovery.ts";
import { createSettings } from "./index.ts";

type Project = { project?: string };
type Target = Project & { name: string; profile?: string };
type Layer = Target & { scope: Scope };
type Query = Target & { scope?: Scope };

async function settings({ name, project, profile }: Target) {
  return createSettings(await findSettings(name, project), { profile });
}

async function resolve(input: Target) {
  return (await settings(input)).resolve();
}

export const list = command<Project>(({ project }) => listSettings(project));
export const init = command<Layer>(async input => (await settings(input)).init(input.scope));
export const schema = command<Query>(async input => (await settings(input)).schema(input.scope ?? "user"));
export const edit = command<Layer>(async input => (await settings(input)).edit(input.scope));
export const get = command<Target>(async input => (await resolve(input)).values);
export const set = command<Layer & { field: string; value: string }>(async input =>
  (await settings(input)).set(input.scope, input.field, input.value));
export const explain = command(resolve);
export const check = command<Query>(async input => (await settings(input)).check(input.scope));
