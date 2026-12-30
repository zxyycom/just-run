import { realpath, stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkRevision, readRevision } from "@just-run/paths/isolation";
import { home } from "@just-run/sources/project";
import { stableBin, type Bin, type Call, type Choice, type State } from "./model.ts";
import { createSelector } from "./select.ts";
import { readOptionalState, readState } from "./store.ts";
import { candidate } from "./verify.ts";

// 只读连续前缀。命令、业务选项和 -- 都结束解析，连同其余参数原样交接。
function prefix(bin: Bin, args: string[]) {
  let cwd = process.cwd();
  let root = home();
  let version: string | undefined;
  let trial: string | undefined;
  const seen = new Set<string>();
  let i = 0;
  while (args[i]?.startsWith("--jr-")) {
    const key = args[i++];
    if (seen.has(key)) throw new Error(key + " 不能重复指定");
    seen.add(key);
    if (key === "--jr-explain" || key === "--jr-follow") continue;
    if (!["--jr-version", "--jr-home", "--jr-cwd", "--jr-try"].includes(key)) {
      throw new Error("不支持的受管选项：" + key.split("=")[0]);
    }
    const value = args[i++];
    if (!value?.trim() || value.startsWith("-")) throw new Error(key + " 需要参数");
    if (key === "--jr-version") version = value;
    if (key === "--jr-try") trial = value;
    if (key === "--jr-home") root = resolve(value);
    if (key === "--jr-cwd") cwd = resolve(value);
  }
  if (trial && version) throw new Error("--jr-try 与 --jr-version 互斥");
  const rest = args.slice(i);
  const follow = seen.has("--jr-follow");
  if (follow && rest[0] !== "link") throw new Error("--jr-follow 仅适用于 link <命令名>");
  const call: Call = { bin, cwd, home: root, ...(version && { version }) };
  return { call, trial, follow, explain: seen.has("--jr-explain"), rest };
}

export async function dispatch(dir: string, bin: Bin, args: string[]): Promise<void> {
  if (!isAbsolute(dir)) throw new Error("受管部署需要绝对目录");
  const { call, trial, follow, explain, rest } = prefix(bin, args);
  if (!(await stat(call.cwd)).isDirectory()) throw new Error("--jr-cwd 需要工作目录：" + call.cwd);
  call.cwd = await realpath(call.cwd);

  const deploymentRevision = await readRevision(dir);
  const homeRevision = await readRevision(call.home);
  let choice: Choice;
  let state: State | undefined;
  if (trial) {
    // 初次部署也能试用，不把候选临时并入可选集合。
    state = await readOptionalState(dir);
    const host = await candidate(dir, trial);
    choice = { host, entry: host.bins[bin], call, reason: "trial", evidence: { skipped: "显式试用候选，跳过项目选版" } };
  } else {
    state = await readState(dir);
    choice = await createSelector(dir)(state, call);
  }
  if (choice.entry === stableBin(dir, "jr") || choice.entry === stableBin(dir, "global-jr")) {
    throw new Error(choice.entry + "：宿主入口指回受管分派器，请重新准备安装");
  }
  await checkRevision(dir, deploymentRevision);
  await checkRevision(call.home, homeRevision);
  const globalEntry = follow ? stableBin(dir, "global-jr") : undefined;
  if (explain) {
    console.log(JSON.stringify({ ...choice, pointer: state?.pointer, catalogRevision: state?.catalog.revision, globalEntry }));
    return;
  }

  // 同一受信 Node 进程只交接一次，标准流、信号和退出码由目标入口直接处理。
  process.chdir(call.cwd);
  process.env.JR_HOME = call.home;
  process.argv = [process.execPath, choice.entry, ...rest];
  if (globalEntry) process.argv.splice(2, 0, "--jr-managed-link", globalEntry);
  await import(pathToFileURL(choice.entry).href);
}
