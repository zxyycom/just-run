import { failure } from "@just-run/cli";
import { command, json, terminal } from "@just-run/cli/terminal";
import { findSettings, listSettings, sharedSettingsDeclarations } from "./settings-discovery.ts";
import { createSettings, createSharedSettings } from "@just-run/settings";

type Scope = Parameters<ReturnType<typeof createSettings>["init"]>[0];

type Environment = { in?: string };
type Target = Environment & { name?: string; profile?: string; shared?: boolean };
type Layer = Target & { scope: Scope };
type Query = Target & { scope?: Scope };

function usage(message: string) {
  return failure(new Error(message), 2);
}

async function withSettings({ name, in: directory, profile, shared }: Target,
  run: (settings: ReturnType<typeof createSettings>) => unknown) {
  if (shared) {
    if (profile !== undefined) return usage("--shared 不能与 --profile 同时使用");
    if (name !== undefined) return usage("--shared 代替插件名，不能同时指定插件名");
    return json(await run(createSharedSettings(await sharedSettingsDeclarations(directory))));
  }
  if (!name) return usage("请指定插件名，或使用 --shared");
  return json(await run(createSettings(await findSettings(name, directory), { profile })));
}

export const list = command<Environment>(input => listSettings(input.in));
export const init = terminal<Layer>(input => withSettings(input, settings => settings.init(input.scope)));
export const schema = terminal<Query>(input => withSettings(input, settings => settings.schema(input.scope ?? "user")));
export const edit = terminal<Layer>(input => withSettings(input, settings => settings.edit(input.scope)));
export const get = terminal<Target>(input => withSettings(input, settings => {
  const { values, requests } = settings.inspect();
  if (requests.length) throw Error("存在待取设置请求；请运行 settings explain 查看来源，再由受信调用方读取设置");
  return values;
}));
export const set = terminal<Layer & { nameOrField: string; fieldOrValue: string; value?: string }>(async input => {
  const { nameOrField, fieldOrValue, value, shared, scope } = input;
  if (shared) {
    if (!nameOrField || value !== undefined) return usage("--shared 需要字段和值");
    return withSettings(input, settings => settings.set(scope, nameOrField, fieldOrValue));
  }
  if (!fieldOrValue || value === undefined) return usage("需要插件名、字段和值");
  return withSettings({ ...input, name: nameOrField }, settings => settings.set(scope, fieldOrValue, value));
});
export const unset = terminal<Layer & { nameOrField: string; field?: string }>(async input => {
  const { nameOrField, field, shared, scope } = input;
  if (shared) {
    if (!nameOrField || field !== undefined) return usage("--shared 只需要字段");
    return withSettings(input, settings => settings.unset(scope, nameOrField));
  }
  if (!field) return usage("需要插件名和字段");
  return withSettings({ ...input, name: nameOrField }, settings => settings.unset(scope, field));
});
export const explain = terminal<Target>(input => withSettings(input, settings => {
  const { values, sources, requests } = settings.inspect();
  return requests.length ? { values, sources, requests } : { values, sources };
}));
export const check = terminal<Query>(input => withSettings(input, settings => settings.check(input.scope)));
