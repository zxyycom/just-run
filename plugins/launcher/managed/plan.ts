import { randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkDirectory } from "@just-run/paths";
import { readRevision } from "@just-run/paths/isolation";
import { entryScript } from "./entry.ts";
import { inspect } from "./inspect.ts";
import { fingerprint, type Host, type State } from "./model.ts";
import { createSnapshot, type Snapshot } from "./snapshot.ts";
import { initialPointer, publishCatalog, readOptionalState, readState, ready, withDeploymentLock, writePointer } from "./store.ts";
import { candidate, verifyHost } from "./verify.ts";

type Input = {
  action: "add" | "switch" | "rollback";
  id?: string;
  projects: string[];
  homes: string[];
  confirm?: string;
  initial?: boolean;
};

function targetId(input: Input, state?: State) {
  if (input.action === "rollback") {
    if (input.id !== undefined) throw new Error("回退只使用默认引用中的前值，请勿指定目标");
    if (!state?.pointer.previous) throw new Error("默认引用没有可回退的前值，请用 jr-admin status 核查");
    return state.pointer.previous;
  }
  if (!input.id?.trim()) throw new Error("请指定受信安装身份");
  return input.id;
}

function installed(state: State, id: string) {
  const host = state.catalog.hosts.find(item => item.id === id);
  if (!host) throw new Error("目标不在可选集合，请先用 jr-admin add 加入受信安装");
  return host;
}

async function installation(snapshot: Snapshot, dir: string, host: Host) {
  const base = join(dir, "hosts", host.id);
  await verifyHost(dir, host);
  await snapshot.directory(base);
  if (await snapshot.canonical(join(base, "node_modules", "just-run")) !== host.root) {
    throw new Error(base + "：安装根不属于当前部署，请用 jr-admin status 核查");
  }
  for (const name of ["package.json", "pnpm-workspace.yaml", "pnpm-lock.yaml"]) await snapshot.file(join(base, name));
  await snapshot.directory(host.root);
  for (const file of [join(host.root, "package.json"), join(host.root, "jr.yaml"), host.bins.jr, host.bins["global-jr"]]) {
    await snapshot.file(file);
  }
}

async function review(dir: string, input: Input) {
  const snapshot = createSnapshot();
  await snapshot.watch("revision:" + dir, () => readRevision(dir));
  await snapshot.directory(dir);
  await snapshot.directory(join(dir, "bin"));
  for (const name of ["jr", "global-jr", "jr-admin"]) {
    const file = join(dir, "bin", name);
    if (!await snapshot.file(file) || await readFile(file, "utf8") !== entryScript(name)
      || process.platform !== "win32" && !((await stat(file)).mode & 0o111)) {
      throw new Error(file + "：受管入口缺失、内容不符或不可执行，请先核对部署");
    }
  }
  const catalog = join(dir, "catalog.json");
  const pointer = join(dir, "default.json");
  const present = await snapshot.file(catalog);
  await snapshot.file(pointer);
  const resume = !present && input.action === "add" && input.initial && input.id
    ? await initialPointer(dir, input.id) : undefined;
  const state = resume ? undefined : await readOptionalState(dir);
  if (!state && (input.action !== "add" || !input.initial)) {
    throw new Error("首次加入须用 jr-admin add --initial 明确初始默认安装");
  }
  if (input.initial && state) throw new Error("已有默认安装，请去掉 --initial；改默认请另用 switch");
  const id = targetId(input, state);
  const current = state && installed(state, state.pointer.id);
  const add = input.action === "add";
  const existing = state?.catalog.hosts.find(host => host.id === id);
  if (add) {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("请指定 jr-admin prepare 返回的候选身份");
    await checkDirectory(join(dir, "hosts", id), dir);
    await snapshot.file(join(dir, "hosts", id, "host.json"));
    await snapshot.file(join(dir, "hosts", id, "host.tgz"));
  }
  const target = add ? await candidate(dir, id) : existing;
  if (!target) throw new Error("目标不在可选集合，请先用 jr-admin add 加入受信安装");
  if (target.id !== id || existing && !isDeepStrictEqual(existing, target)) {
    throw new Error("候选与已有安装身份或内容不符，请核对后重新准备");
  }
  if (current && current.id !== id) await installation(snapshot, dir, current);
  await installation(snapshot, dir, target);

  const changed = add ? !existing : id !== current?.id;
  const hosts = state?.catalog.hosts ?? [];
  // 预演时保留已有修订。新修订只在锁内确认成功后生成，不能参与确认值的计算。
  const next: State = {
    catalog: { revision: state?.catalog.revision ?? "", hosts: add && changed ? [...hosts, target] : hosts },
    pointer: state && (add || !changed) ? state.pointer : resume ?? {
      revision: state?.pointer.revision ?? "", id, ...(current && { previous: current.id }),
    },
  };
  const impact = await inspect(snapshot, dir, state, next, input.projects, input.homes);
  // 只核对命中的安装；默认版以外的项目宿主也必须参加最终重验。
  const checked = new Set([current?.id, target.id]);
  for (const { before, after } of impact.projects) {
    for (const choice of [before, after]) {
      if (choice?.status !== "selected" || checked.has(choice.host.id)) continue;
      await installation(snapshot, dir, choice.host);
      checked.add(choice.host.id);
    }
  }
  const writes = !changed ? [] : !state && !resume ? [pointer, catalog] : [add ? catalog : pointer];
  const report = {
    dir, action: input.action, target, changed, writes,
    catalogRevision: state?.catalog.revision, pointer: state?.pointer ?? resume,
    before: current, after: installed(next, next.pointer.id), ...impact,
    recovery: {
      status: join(dir, "bin", "jr-admin") + " status",
      rollback: add ? "回退默认不会移除候选，请保留已加入的安装" : "保留前值安装；核对已发布修订，重新预检并确认 rollback",
    },
  };
  if (current && current.id !== id) await verifyHost(dir, current);
  await verifyHost(dir, target);
  const evidence = await snapshot.finish();
  if (!resume && !isDeepStrictEqual(state, await readOptionalState(dir))) {
    throw new Error("部署修订已变化，请重新预检");
  }
  await ready(dir);
  const token = fingerprint({ state, report, evidence });
  if (input.confirm !== undefined && input.confirm !== token) throw new Error("确认值不符或预检已过期，请重新预检");
  return { report: { ...report, token }, next, resume };
}

export async function plan(dir: string, input: Input) {
  if (!isAbsolute(dir)) throw new Error("受管部署需要绝对目录");
  if (!["add", "switch", "rollback"].includes(input.action)) throw new Error("未知受管操作");
  dir = resolve(dir);
  // 在任何等待之前固定本次操作和授权范围。
  const request = { ...input, projects: [...input.projects], homes: [...input.homes] };
  if (request.confirm === undefined) {
    const { report } = await review(dir, request);
    return { ...report, applied: false };
  }

  // 已确认的无差异请求也不取写锁；发生竞争时不能从这条只读分支转入发布。
  const state = request.initial ? undefined : await readOptionalState(dir);
  const unchanged = request.action === "add" ? state?.catalog.hosts.some(host => host.id === request.id)
    : state && targetId(request, state) === state.pointer.id;
  if (unchanged) {
    const { report } = await review(dir, request);
    if (report.changed) throw new Error("部署在预检期间发生变化，请重新预检");
    return { ...report, applied: false };
  }

  // lockStore 会补建父路径，不能把确认请求当作创建部署的授权。
  await realpath(dir);
  return withDeploymentLock(dir, async () => {
    const { next, report, resume } = await review(dir, request);
    if (!report.changed) throw new Error("部署在预检期间发生变化，请重新预检");
    if (request.action === "add") {
      next.catalog.revision = randomUUID();
      const first = request.initial && !resume;
      if (first) next.pointer.revision = randomUUID();
      await publishCatalog(dir, next.catalog, first ? next.pointer : undefined);
    } else {
      next.pointer.revision = randomUUID();
      await writePointer(dir, next.pointer);
    }
    const published = await readState(dir);
    if (!isDeepStrictEqual(published, next)) throw new Error("发布后状态不符，请保留现场并用 jr-admin status 核查");
    return { ...report, applied: true, published: { revision: published.catalog.revision, pointer: published.pointer } };
  });
}
