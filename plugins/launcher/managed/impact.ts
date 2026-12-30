import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { object } from "@just-run/contracts/values";
import { compatible, matches } from "@just-run/sources/cache";
import { readDependencies } from "@just-run/sources/dependencies";
import { isPackageRef } from "@just-run/sources/references";
import { commandName, document, locked, type Pin, type Pins } from "@just-run/sources/release";
import { stableBin, type Choice } from "./model.ts";
import type { Snapshot } from "./snapshot.ts";

function keys(table: unknown) {
  return object(table) ? Object.keys(table) : [];
}

function compatibility(required: string | undefined, before?: string, after?: string) {
  function check(actual?: string) {
    if (!actual) return "unknown";
    if (!required) return "unspecified";
    return required === actual ? "match" : "conflict";
  }
  return { required, before: check(before), after: check(after) };
}

function release(alias: string, pin: Pin, before?: string, after?: string) {
  const remote = URL.parse(pin.source);
  const source = pin.sourceName ?? (remote?.protocol === "https:" ? remote.origin + remote.pathname : pin.source.split(/[?#]/)[0]);
  return {
    alias, name: pin.name, version: pin.version, source,
    commands: keys(pin.exports.cli), actions: keys(pin.exports.actions), runtime: compatibility(pin.runtime, before, after),
  };
}

// 只判断声明与当前消费锁。不能把锁中的其他别名、未执行的模块或本机缓存当成已验证的调用。
export async function bindings(snapshot: Snapshot, file: string, before?: string, after?: string) {
  const lock = join(dirname(file), "jr.lock");
  if (!await snapshot.file(file)) return { file, status: "absent" as const };
  const present = await snapshot.file(lock);
  try {
    const doc = await document(file);
    const { refs, runtime } = await readDependencies(file, doc);
    const pins: Pins = present ? locked(await readFile(lock, "utf8"), lock, "browse").plugins : {};
    const providers = [];
    const unresolved = [];
    for (const [alias, ref] of Object.entries(refs)) {
      const pin = Object.hasOwn(pins, alias) ? pins[alias] : undefined;
      if (pin && matches(pin, ref, file) && compatible(pin, ref)) providers.push(release(alias, pin, before, after));
      else unresolved.push({ alias, kind: isPackageRef(ref) ? "package" : "source", status: pin ? "conflict" : "unknown" });
    }
    const exported: Record<string, unknown> = object(doc.exports) ? doc.exports : {};
    const commands = [...keys(doc.commands), ...keys(exported.cli)];
    const custom = doc.defaultCli !== undefined || commands.length > 0;
    return {
      file, lock, status: "declared" as const, commands, actions: keys(exported.actions), custom,
      runtime: compatibility(runtime, before, after), providers, unresolved,
    };
  } catch {
    return { file, lock, status: "unknown" as const, reason: "请核对清单、声明及发行锁，无法静态确认提供方" };
  }
}

export async function homeImpact(snapshot: Snapshot, dir: string, home: string, before: Choice | undefined, after: Choice) {
  const root = await snapshot.canonical(home) ?? home;
  const present = await snapshot.directory(root);
  const providers = await bindings(snapshot, join(root, "jr.yaml"), before?.host.version, after.host.version);
  const commands = providers.status === "unknown" ? "unknown" : providers.status === "declared" && providers.custom
    ? "custom" : "host";
  const candidates = providers.status === "declared" ? providers.providers.filter(item => item.commands.includes("global-jr")) : [];
  const host = candidates.length === 1 ? candidates[0] : undefined;
  const next = host?.name === "just-run"
    ? { alias: host.alias, version: host.version, source: host.source, status: "declared" } : { status: "unknown" };
  const links = [];
  const bin = join(root, "bin");
  const global = stableBin(dir, "global-jr");
  for (const name of await snapshot.members(bin)) {
    links.push(await inspectLink(snapshot, join(bin, name), name, global));
  }
  return {
    present: !!present, commands, providers, links, service: {
      online: "unknown", next, changed: false,
      instances: await snapshot.members(join(root, "instances")),
      note: "下次启动仍由本 Home 的全局发行绑定决定；未探活或校验服务制品",
    },
  };
}

// 只解释已部署文件，不凭头部认领链接。正文不完整或旧协议分派不明时保留并提示复查。
async function inspectLink(snapshot: Snapshot, file: string, filename: string, global: string) {
  const unknown = { file, status: "unknown", action: "preserve" };
  const windows = process.platform === "win32";
  if (!await snapshot.file(file)) throw new Error(file + "：读取期间链接消失，请重新预检");
  if (windows && !filename.endsWith(".cmd")) return unknown;
  const name = windows ? filename.slice(0, -4) : filename;
  try { commandName(name); } catch { return unknown; }
  const body = await readFile(file, "utf8");
  const header = /^(?:#!\/bin\/sh\n# jr:|@rem jr:)([\w-]+)\r?\n/.exec(body);
  if (!header) {
    const direct = windows
      ? /^@setlocal\r\n@set "JR_INVOKED_AS=([^"]+)"\r\n@node "%~dp0[^"]+" %\*\r\n$/
      : /^#!\/bin\/sh\nexport JR_INVOKED_AS=([^\n]+)\nexec node "\$\(dirname "\$0"\)\/[^"]+" "\$@"\n$/;
    return direct.exec(body)?.[1] === name ? { ...unknown, status: "direct" } : unknown;
  }
  let record: unknown;
  try { record = JSON.parse(Buffer.from(header[1], "base64url").toString()); }
  catch { return unknown; }
  if (!object(record) || typeof record.entry !== "string" || typeof record.alias !== "string") return unknown;
  const { entry, alias } = record;
  if (!isAbsolute(entry) || !/^[\w][\w.+-]*$/.test(alias) || /[\0\r\n"]/.test(entry)) return unknown;
  if (typeof record.source !== "string") return unknown;
  const setup = windows
    ? '@rem jr:' + header[1] + '\r\n@setlocal DisableDelayedExpansion\r\n@set "JR_HOME=%~dp0.."\r\n@set "JR_INVOKED_AS=global-jr"\r\n'
    : '#!/bin/sh\n# jr:' + header[1] + '\nexport JR_HOME="$(dirname "$0")/.."\nexport JR_INVOKED_AS=global-jr\n';
  const display = windows ? '@set "JR_CLI=' + name + '"\r\n' : "export JR_CLI=" + name + "\n";
  // 入口路径本身也可能含有旧协议的字样，按完整正文区分。
  function matchesBody(args: string) {
    const invoke = windows ? '@node "' + entry.replaceAll("%", "%%") + '"' + args + ' %*\r\n'
      : "exec node '" + entry.replaceAll("'", "'\\''") + "'" + args + ' "$@"\n';
    return body === setup + display + invoke || body === setup + invoke;
  }
  const current = matchesBody(' exec --from "' + alias + '" -- "' + name + '"');
  if (!current && !matchesBody(' project run "' + alias + '" "' + name + '"')) return unknown;
  const protocol = current ? "exec --from" : "project run";
  const follows = entry === global && current;
  const dispatch = follows ? "global" : "unknown";
  return { ...unknown, entry, alias, protocol, dispatch, status: follows ? "following" : "fixed" };
}
