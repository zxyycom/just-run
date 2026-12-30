import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { text } from "@just-run/contracts/values";
import { home } from "@just-run/sources/project";
import type { Catalog, Pointer } from "./model.ts";
import { readCatalog, readPointer } from "./store.ts";
import { verifyHost } from "./verify.ts";

const help = new Map([
  ["status", "jr-admin status"],
  ["prepare", "jr-admin prepare <包.tgz> --integrity <SRI> [--source <来源>] [--store <目录>] [--cache <目录>]"],
  ["add", "jr-admin add <安装身份> [--initial] [--project <目录>] [--home <目录>] [--confirm <预览凭据>]"],
  ["switch", "jr-admin switch <安装身份> [--project <目录>] [--home <目录>] [--confirm <预览凭据>]"],
  ["rollback", "jr-admin rollback [--project <目录>] [--home <目录>] [--confirm <预览凭据>]"],
]);
const guide = "首次使用：用 prepare 离线准备受信包，再用 add <安装身份> --initial 设置默认版。"
  + "加入、切换和回退时先预览，核对后用 --confirm 确认。";
const usage = [...help.values(), guide].join("\n");

// 不依赖默认版、全局命令树或包管理器。即使默认引用损坏也能逐个核对安装。
async function status(dir: string) {
  const errors: string[] = [];
  let catalog: Catalog | undefined;
  let pointer: Pointer | undefined;
  try {
    catalog = await readCatalog(dir);
    pointer = await readPointer(dir, catalog);
  } catch (cause) {
    errors.push(cause instanceof Error ? cause.message : "读取安装集合或默认引用失败");
  }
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
  if (errors.length) process.exitCode = 1;
  return { dir, revision: catalog?.revision, pointer, hosts, errors };
}

async function manage(dir: string, action: string, args: string[]) {
  if (action === "status" && !args.length) return status(dir);
  if (action === "prepare") {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
      integrity: { type: "string" }, source: { type: "string" }, store: { type: "string" }, cache: { type: "string" },
    } });
    if (positionals.length !== 1) throw new Error(usage);
    const archive = text(positionals[0], "archive");
    const integrity = text(values.integrity, "--integrity");
    const { prepare } = await import("./prepare.ts");
    return prepare(dir, { archive, integrity, source: values.source, store: values.store, cache: values.cache });
  }
  if (action !== "add" && action !== "switch" && action !== "rollback") throw new Error(usage);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    initial: { type: "boolean" }, confirm: { type: "string" },
    project: { type: "string", multiple: true }, home: { type: "string", multiple: true },
  } });
  if (positionals.length !== (action === "rollback" ? 0 : 1) || values.initial && action !== "add") throw new Error(usage);
  const projects = (values.project ?? []).map(path => resolve(text(path, "--project")));
  const homes = values.home?.map(path => resolve(text(path, "--home"))) ?? [home()];
  const { plan } = await import("./plan.ts");
  return plan(dir, { action, id: positionals[0], projects, homes, initial: values.initial, confirm: values.confirm });
}

export async function admin(dir: string, args: string[]) {
  const [action, ...rest] = args;
  if (!action || action === "--help") return console.log(usage);
  if (rest.length === 1 && rest[0] === "--help" && help.has(action)) return console.log(help.get(action) + "\n" + guide);
  console.log(JSON.stringify(await manage(dir, action, rest)));
}
