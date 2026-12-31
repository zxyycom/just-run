# Design

在投影时分别筛选依据，不在插件中替应用决定流量归属。

## Context

[metadata 与 fastRow](../../plugins/extensions/mihomo/frames.ts)在取路径尾名之前先看 process，快帧还省略了部分可用于判断输入有效性的字段。
[现有文档](../../plugins/extensions/mihomo/README.md)描述回退而非独立保留；[旧测试](../../plugins/extensions/mihomo/test/mihomo.test.ts)允许从相对路径取尾名。

## Goals / Non-Goals

作用于受信 Node 的 readController 与 connectionReader。不返回完整路径、扩充 JR 摘要或增加读取，不负责应用分类、跨帧关联或发起测量。

## Decisions

### Intended Change

优先保留旧字段的回退用法，用独立依据给出合格的进程名、绝对路径尾名；不从 URL、相对路径、带参数命令行猜名称。只忽略异常名称本身，不放宽帧结构及计数校验。
快帧丢弃明细前区分字段缺失和类型异常；可传递有效性而不增加地址。

### Resulting Impacts

用模拟管道向两个入口注入 Alpha/Beta 冲突、仅大小写不同、单侧缺失或非字符串、unknown 及无效路径，验证使用方能独立判断。
再注入错误类型的网络字段、坏计数、缺测与零，核对坏行不会被误当作可归因行，保留正常计数和行序。
核对制品类型、请求数、[摘要四字段](../../plugins/extensions/mihomo/jr.yaml)及脱敏错误。

## Risks / Trade-offs

直接改已有 processPath 的含义可能使旧调用方把冲突行归到错误应用。新增字段也可能影响要求精确形状的调用方，应先按安装包的实际类型和旧样例复核。

## Open Questions

旧样例从相对路径回退，不能作为新的可信依据。先用同一份旧消费代码和新需求样本对照；如新增字段会破坏原有精确形状，优先选择显式启用的投影，不静默重定义旧字段。
