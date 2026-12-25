# Design

区分目录越界与模块入口证据。

## Context

仅知道文件在目录外或包名已声明，无法判断调用方是否借用了其他项目的内部实现。参见[项目边界调查](../../docs/records/investigations/261225-review-project-boundaries.md)。

## Goals / Non-Goals

审阅者可以区分已有公开入口证据、疑似内部引用和证据不足的情况。本轮不引入新的插件格式，也不发布制品。

## Decisions

### Intended Change

按[双入口决策](../../docs/records/decisions/261225-colocate-jr-and-node-entries.md)实施：复用 project-review 及导入分析回调，补充静态线索。

### Resulting Impacts

报告是审阅建议，保留原有目录外记录和阶段信息；不执行被查代码。

## Risks / Trade-offs

同仓解析可能掩盖缺失的依赖。对照本地受信项目和临时消费项目验证，以实际观察结果判断是否达到验收条件。

## Open Questions

无。

## Implementation Observations

- `project-review` 复用包清单和导入回调，区分目录外、已知内部文件、未声明依赖、未导出路径及证据不足。
  Node 精确入口与 JR 入口合并追踪。清单包绑定查项目根，源码导入查审阅根内最近的包。
- Linux x64、Node 26.8.2。`node --test tests/projects/project-review.test.ts` 通过 13 项。
  临时项目覆盖独立 Node 入口、声明文件、父子包声明与导出冲突、条件和模式、失效路径及循环导入。
- 对 `git ls-files '*jr.yaml'` 的 50 份清单调用仓库 `boundaries` 请求并传 `--imports`。
  根项目曾有 263 条错归父包的未声明提示；按发起文件定位后，全仓三类有确切违规证据的记录均为 0。
  181 条目录外引用和 63 条待核实项仍保留，见[报告解读](../../plugins/project-review/README.md#读报告)。
- 同一工作树下全量门禁与 0.3.0 本地候选构建通过。审阅结果提供线索，不替代包外消费，也不作为发布门禁。
