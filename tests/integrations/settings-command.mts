import { createSettings } from "@just-run/settings";

export default function readSettings() {
  const settings = createSettings({ id: "fixture", fields: { quality: { type: "integer", default: 81 } } });
  const { values, sources } = settings.resolveSync();
  return { quality: values.quality, source: sources.quality };
}
