# Design

进程寿命由插件环境管理，通信方式按工具能力选用。

## Context

[音频](../../plugins/audio-kit/actions.mjs)、[视频](../../plugins/video-kit/actions.mjs)、[图像](../../plugins/image-kit/actions.mjs)和[绘图](../../plugins/plot-kit/plot.mjs)是可比较的独立入口。可复用实例已有[生命周期约定](../../docs/records/decisions/261218-manage-instance-lifetimes-by-environment.md)。

## Goals / Non-Goals

优先复用现有原生接入，覆盖单次进程和可选的长寿命实例。使用 Python 工具做验证，不要求每个工具实现同一种通信协议。

## Decisions

### Intended Change

1. 对照四个入口，归并解释器定位、启动、取消与退出诊断中相同的部分。单次工具继续使用原标准流。
2. 支持多次调用的插件按环境、实现版本与启动配置复用实例。通信适配负责消息边界、请求号、诊断流和背压；只支持串行的工具保持串行。
3. 生命周期负责借用、关闭、失联和资源归还。涉及长期额度时复用实例占用契约；数据引用由数据插件管理。

### Resulting Impacts

公开文档用一对单次与复用样例说明如何选择。`adopt-shared-execution-in-plugins` 负责业务迁移，宿主只需知道实例能否安全卸载。

## Risks / Trade-offs

常驻会保留库状态并抬高内存基线。交替使用不同输入及取消后再次调用，验证结果隔离；不具备安全复用条件时保留单次路径。

### 验收证据

`native-processes.ts`、`native-media.ts 5`、`native-idle.ts` 覆盖四类媒体工具、并发取消、失联、版本隔离和真实子进程释放。每组五次调用的 Python 启动次数由 5 降至 1。图像测量总计 2962 → 561 ms；绘图驻留约 78 MiB。队列操作均摊常数，传输随字节线性增长，长片吞吐未作推断。

## Open Questions

已确认：四类媒体工具均可按环境绑定串行 Python 实例。频繁取色优先复用，绘图按内存预算选择，普通命令继续单次启动。
