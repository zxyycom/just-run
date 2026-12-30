import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { createRequirements, type Requirement } from "@just-run/pnpm/requirements";
import { findManifest, localManifest } from "@just-run/sources/project";
import { compare, Range, valid } from "semver";
import type { Call, Choice, Host, State } from "./model.ts";
import { verifyHost } from "./verify.ts";

function unique(hosts: Host[], matches: Host[], at: string) {
  if (!matches.length) {
    const versions = [...new Set(hosts.map(host => host.version))];
    throw new Error(at + "：没有匹配的受信安装。本机已加入版本：" + versions.join("、")
      + "。请用 jr-admin status 核实安装，或准备并加入对应版本");
  }
  if (matches.length > 1) {
    throw new Error(at + "：匹配多个受信安装，存在歧义；请用 jr-admin status 核对来源，再用 --jr-version 指定安装身份");
  }
  return matches[0];
}

function match(hosts: Host[], requirement: Exclude<Requirement, { kind: "absent" }>) {
  const { manifest, group, specifier } = requirement;
  const at = manifest + " " + group + ".just-run";
  if (requirement.kind === "locked") {
    const { lock, version, source, integrity } = requirement;
    // 未记录来源时，只接受集合里能以版本和原包摘要唯一定位的安装。
    const matches = hosts.filter(host => host.version === version && host.integrity === integrity
      && (source === undefined || host.source === source));
    return unique(hosts, matches, at + "（" + lock + " 锁定 " + version + "，核对来源及 integrity）");
  }
  const spec = specifier.trim();
  const range = /^[0-9]/.test(spec) && valid(spec) ? undefined : new Range(spec);
  const best: Host[] = [];
  for (const host of hosts) {
    if (range ? !range.test(host.version) : spec !== host.version) continue;
    const order = best.length ? compare(host.version, best[0].version) : 1;
    if (order > 0) best.length = 0;
    if (order >= 0) best.push(host);
  }
  return unique(hosts, best, at + " 无锁范围 " + spec + " 的最高匹配版");
}

// 一个选择器对应一次启动或一轮预览。替换集合和默认引用时共用项目事实，确认时另建选择器。
export function createSelector(dir: string) {
  const requirements = createRequirements();
  const projects = new Map<string, Promise<Requirement>>();

  async function choose({ catalog: { hosts }, pointer }: State, call: Call) {
    const fallback = () => unique(hosts, hosts.filter(host => host.id === pointer.id), "默认引用 " + pointer.id);
    if (call.version !== undefined) {
      const matches = hosts.filter(host => host.id === call.version || host.version === call.version);
      return { host: unique(hosts, matches, "--jr-version 需要安装身份或唯一精确版"), reason: "explicit",
        evidence: { skipped: "已指定宿主，跳过项目选版" } };
    }
    if (call.bin === "global-jr") {
      return { host: fallback(), reason: "default", evidence: { skipped: "global-jr 跳过项目选版" } };
    }

    try {
      const file = await findManifest(await realpath(call.cwd));
      const project = file && await localManifest(file, call.home);
      if (!project) {
        return { host: fallback(), reason: "default", evidence: { file, skipped: file ? "命中全局根" : "未找到 jr.yaml" } };
      }
      let pending = projects.get(project);
      if (!pending) {
        pending = requirements(dirname(project), "just-run");
        projects.set(project, pending);
      }
      const requirement = await pending;
      const evidence = { project, requirement };
      if (requirement.kind === "absent") return { host: fallback(), reason: "default", evidence };
      const reason = requirement.kind === "locked" ? "locked" : "range";
      return { host: match(hosts, requirement), reason, evidence };
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : "无法确认宿主要求";
      throw new Error(detail + "。请核对声明与 pnpm 锁；可用 global-jr 绕过项目或直调已知可用的入口", { cause });
    }
  }

  return async (state: State, call: Call): Promise<Choice> => {
    const selected = await choose(state, call);
    const { host } = selected;
    await verifyHost(dir, host);
    return { ...selected, entry: host.bins[call.bin], call };
  };
}
