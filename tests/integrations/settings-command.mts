import { createSettings } from "@just-run/settings";

export default async function readSettings() {
  const settings = createSettings({ id: "fixture", fields: { quality: 81, format: "png", width: 0 } });
  const { values, sources } = await settings.resolve(["quality", "format", "width"]);
  return { ...values, source: sources.quality };
}
