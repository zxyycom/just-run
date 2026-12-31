# Design

快慢帧共用名称筛选，显式证据投影保留两个来源，默认投影继续提供缺名回退。

## Context

`2e0bcf7` 的 `metadata` 对两个名称都做字符串校验，却只在缺名时取路径尾名。旧调用方依赖精确字段形状，[回退用例](../../plugins/extensions/mihomo/test/mihomo.test.ts)还接受相对路径。直接重定义 `processPath` 会改变冲突行的含义。

## Goals / Non-Goals

为受信应用保留同一行的可用依据和计数。比较、分类和跨帧关联归应用；观测不返回完整路径、不触发测量或额外读取。

## Decisions

### Intended Change

按[分离证据与归因的决策](../../docs/records/decisions/261231-separate-mihomo-process-evidence-from-attribution.md)，在 `observe.mjs` 中显式选择 `withProcessEvidence.readController()` 或 `withProcessEvidence.connectionReader()`。

- [证据投影](../../plugins/extensions/mihomo/README.md#核对两份进程名)用 `metadata.fromProcess` 和 `metadata.fromPath` 替代两个旧名称字段。
  两侧各有 `{ state, name }`：`present` 保留名称和原大小写，`missing` 或 `invalid` 时名称为 `null`。
- 默认调用保留 `process`、`processPath`。缺名或空白时仍可从相对路径或 `file:/Dir/App.exe` 回退；字符串 `unknown` 阻止回退。证据投影拒绝这两类路径，把 `unknown` 视为缺失。

### Resulting Impacts

- 证据快帧先检查 `network`、`destinationIP` 再裁剪。类型错误时 `otherFieldsValid: false`，保留有效字节和位置。身份、链或计数损坏时流量字段一起置空。慢帧遇到这些错误仍拒绝整帧。
- 默认快帧在名称类型正常时仍忽略被裁去的网络字段。若名称类型错误，默认快慢帧只在其余字段有效时保留另一侧的合格名称，路径须为绝对路径。叠加网络或流量字段错误时，快帧该行返回 `null`，慢帧拒绝。
- `observe.d.mts` 内联[名称证据类型](../../plugins/extensions/mihomo/frames.ts)，消费方不必解析作者的 `frames.ts`。用同一插件包核对新旧调用、请求次数和四字段摘要。

## Risks / Trade-offs

`otherFieldsValid: true` 只说明名称以外的字段通过校验，不保证字段齐全或归属已知。

输入应为单个名称或路径。`/opt/Tools Lab/Baker.exe` 与命令加相对参数可能同形，仅凭文本无法区分。保守筛选也可能排除空白后接 `-x` 或含 `.exe/` 的合法路径。

## Open Questions

无。新旧消费代码的[同包对照](tasks.md#离线验收证据)支持显式选择，不向旧行追加字段。
