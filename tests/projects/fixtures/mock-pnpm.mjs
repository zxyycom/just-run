#!/usr/bin/env node
import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";

const cwd = process.cwd();
const args = process.argv.slice(2);
appendFileSync(process.env.CALL_LOG, JSON.stringify({ cwd, args }) + "\n");
assert(!Object.keys(process.env).some(name => name.toLowerCase() === "npm_config_workspace_dir"));
assert.equal(process.env.pnpm_config_verify_deps_before_run, "false");
if (process.env.FAIL_AT === cwd && args.includes("setup:dev")) process.exitCode = 9;
