import { settings, sharedSettings, type SettingsContext, type SettingsDefaults } from "./settings.ts";

export type { SettingsContext, SettingsDefaults };
export { createProviderReader, type SettingsProviders } from "./providers.ts";

export function createSettings(declaration: unknown, context: SettingsContext = {}, defaults?: SettingsDefaults) {
  return settings(declaration, context, { defaults });
}

export function createSharedSettings(declarations: readonly unknown[], context: SettingsContext = {}) {
  return sharedSettings(declarations, context);
}
