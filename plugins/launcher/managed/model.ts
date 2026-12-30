import { hash } from "node:crypto";
import { join } from "node:path";

export type Bin = "jr" | "global-jr";
export type Host = {
  id: string;
  version: string;
  source: string;
  integrity: string;
  root: string;
  bins: Record<Bin, string>;
  digest: string;
  lock: string;
};

export type Catalog = { revision: string; hosts: Host[] };
export type Pointer = { revision: string; id: string; previous?: string };
export type State = { catalog: Catalog; pointer: Pointer };
export type Call = { bin: Bin; cwd: string; home: string; version?: string };
export type Choice = { host: Host; entry: string; call: Call; reason: string; evidence?: unknown };

export function stableBin(dir: string, bin: Bin) {
  return join(dir, "bin", bin);
}

export function fingerprint(value: unknown) {
  return hash("sha256", JSON.stringify(value));
}
