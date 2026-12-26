import { readSnapshot } from "./snapshot.ts";
import type { SystemOneSettings } from "../settings.ts";
import { finiteNumber, jsonObject } from "./schema.ts";
import * as v from "valibot";
import catalog from "../resources/models.json" with { type: "json" };

const text = v.pipe(v.string(), v.nonEmpty());
const measurement = v.object({
  score: finiteNumber, actualPercent: finiteNumber, nonHallucinationPercent: v.optional(finiteNumber),
});
const snapshot = v.object({
  benchmark: v.literal("aa"), title: text, version: text,
  leaderboard: v.optional(text), methodology: v.optional(text), scope: v.optional(text),
  metrics: v.pipe(jsonObject, v.record(text, text)),
  tasks: v.pipe(jsonObject, v.record(text, v.object({
    name: text, label: text, scoreWeightPercent: finiteNumber, actualMetric: text,
    actualWeightPercent: finiteNumber, nonHallucinationWeightPercent: v.optional(finiteNumber),
  }))),
  snapshots: v.array(v.object({
    asOf: text, report: text, observedAt: v.nullish(text), scoring: v.nullish(text),
    models: v.array(v.object({
      model: text, name: text, hostName: v.nullable(text), score: finiteNumber,
      accuracyIndex: v.nullable(finiteNumber), weightedLatencyMs: finiteNumber,
      tasks: v.nullable(v.pipe(jsonObject, v.record(text, measurement))),
    })),
  })),
});

// 只在查询单个型号或评测时读取宿主选择的快照。匹配、检查和发送与评测无关。
async function loadSnapshot(settings?: SystemOneSettings) {
  const data = await readSnapshot("aaSnapshot", "AA 快照", snapshot, settings);
  if (!data) return;
  const { snapshots, tasks, metrics, ...overview } = data;
  const rows = snapshots.flatMap(({ models, asOf, report, ...source }) =>
    models.map(({ tasks, ...result }) => ({
      summary: { ...result, asOf, report, adapted: Object.hasOwn(catalog.models, result.model) },
      source,
      tasks,
    }))
  );
  return { overview, tasks, metrics, rows };
}

export async function aaDecisionIndex(model: string, settings: SystemOneSettings) {
  const data = await loadSnapshot(settings);
  if (!data) return null;
  const row = data.rows.find(item => item.summary.model === model);
  if (!row) return null;
  const { score, asOf, report } = row.summary;
  return { score: Number(score.toFixed(2)), asOf, version: data.overview.version, report };
}

export async function benchmarks({ benchmark, model }: { benchmark?: string; model?: string } = {}) {
  if (!benchmark && model) throw new Error("请先指定评测体系；用 system-one benchmarks aa 查看可选型号");
  if (benchmark && benchmark !== "aa") throw new Error("未收录该评测体系；用 system-one benchmarks 查看可选体系");
  const data = await loadSnapshot();
  if (!data) {
    if (!benchmark) return { benchmarks: [] };
    throw new Error("请用 aaSnapshot 设置或 SYSTEM_ONE_AA_SNAPSHOT 指定本机 AA 快照");
  }
  const { rows, overview, metrics, tasks } = data;
  if (!benchmark) return { benchmarks: [{ benchmark: overview.benchmark, title: overview.title, version: overview.version }] };
  if (model === undefined) return { ...overview, models: rows.map(({ summary }) => ({ ...summary })) };

  const row = rows.find(item => item.summary.model === model);
  if (!row) throw new Error("AA 快照中没有该型号；用 system-one benchmarks aa 查看可选型号");
  const results = row.tasks;
  const details = results === null ? null : Object.fromEntries(Object.entries(tasks).map(([id, definition]) => {
    if (!Object.hasOwn(results, id)) throw new Error("AA 评测资源缺少分项：" + id);
    return [id, { ...definition, ...results[id] }];
  }));
  return { ...overview, ...row.summary, ...row.source, metrics, tasks: details };
}
