import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { absent } from "@just-run/paths";
import { readCatalog, readOptionalState } from "./store.ts";
import { verifyHost } from "./verify.ts";
import { text } from "@just-run/contracts/values";

const usage = [
  "jr-admin status",
  "jr-admin prepare <包.tgz> --integrity <SRI> [--source <来源>] [--store <目录>] [--cache <目录>]",
  "jr-admin add <安装身份> [--initial] [--project <目录>] [--home <目录>] [--confirm <预览凭据>]",
  "jr-admin switch <安装身份> [--project <目录>] [--home <目录>] [--confirm <预览凭据>]",
  "jr-admin rollback [--project <目录>] [--home <目录>] [--confirm <预览凭据>]",
].join("\n");

// 不依赖默认版、全局命令树或包管理器。即使默认引用损坏也能逐个核对安装。
async function status(dir: string) {
  const errors: string[] = [];
  const catalog = await readCatalog(dir).catch(cause => {
    errors.push(cause instanceof Error ? cause.message : "读取安装集合失败");
    return undefined;
  });
  const hosts = [];
  for (const host of catalog?.hosts ?? []) {
    try {
      await verifyHost(dir, host);
      hosts.push({ ...host, ok: true });
    } catch (cause) {
      hosts.push({ id: host.id, ok: false });
      errors.push(cause instanceof Error ? cause.message : host.id + "：核验失败");
    }
  }
  let pointer;
  try {
    if (!errors.length || catalog) pointer = (await readOptionalState(dir))?.pointer;
  } catch (cause) {
    errors.push(cause instanceof Error ? cause.message : "读取默认引用失败");
  }
  const pending = !!await lstat(join(dir, ".jr-switch-pending")).catch(absent);
  let transaction;
  if (pending) {
    try {
      transaction = await (await import("./transaction.ts")).transactionStatus(dir);
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : "读取切换标记失败");
    }
  }
  if (errors.length || pending) process.exitCode = 1;
  return { dir, revision: catalog?.revision, pointer, hosts, pending, transaction, errors };
}

async function manage(dir: string, action: string, args: string[]) {
  if (action === "status" && !args.length) return status(dir);
  if (action === "prepare") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      integrity: { type: "string" }, source: { type: "string" }, store: { type: "string" }, cache: { type: "string" },
    } });
    if (positionals.length !== 1) throw new Error(usage);
    const archive = resolve(text(positionals[0], "archive"));
    const integrity = text(values.integrity, "--integrity");
    const { prepare } = await import("./prepare.ts");
    return prepare(dir, {
      archive, integrity, source: values.source, store: values.store && resolve(values.store),
      cache: values.cache && resolve(values.cache),
    });
  }
  if (action !== "add" && action !== "switch" && action !== "rollback") throw new Error(usage);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    initial: { type: "boolean" }, confirm: { type: "string" },
    project: { type: "string", multiple: true }, home: { type: "string", multiple: true },
  } });
  if (positionals.length !== (action === "rollback" ? 0 : 1) || values.initial && action !== "add") throw new Error(usage);
  const projects = (values.project ?? []).map(path => resolve(text(path, "--project")));
  const homes = (values.home ?? [process.env.JR_HOME || join(homedir(), ".jr")]).map(path => resolve(text(path, "--home")));
  const { plan } = await import("./plan.ts");
  return plan(dir, { action, id: positionals[0], projects, homes, initial: values.initial, confirm: values.confirm });
}

export async function admin(dir: string, args: string[]) {
  const [action, ...rest] = args;
  if (!action || action === "--help") return console.log(usage);
  console.log(JSON.stringify(await manage(dir, action, rest)));
}
