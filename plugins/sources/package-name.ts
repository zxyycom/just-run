import { text } from "@just-run/contracts/values";
import { checkPackageName } from "@just-run/paths";

export function packageName(raw: unknown, at: string): string {
  const value = text(raw, at);
  checkPackageName(value, at);
  return value;
}
