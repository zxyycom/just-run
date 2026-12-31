# Tasks

先手算输入量，再逐笔核对预检和两种统计目标。见[分组实测与制品证据](design.md#implementation-observations)，2.2 的插件门禁由点名 System One 的组合门禁覆盖。

## Readiness

- [x] 0.1 在合成通道复现 [A/B/C](https://github.com/zxyycom/just-run/issues/28)；对照两种协议手算多字节文本、转义、选项和拆题重复项，核对 #27 的关联方案与表结构。

## Implementation

- [x] 1.1 在准备与编码路径共用文本和附件计量，覆盖详细预检与发送阶段，保留普通检查的读取边界及原正文口径。
- [x] 1.2 同步回调契约和 SQLite 兼容写入，区分未采集、零和未知用量，维持单目标与停记策略。
- [x] 1.3 更新插件说明和离线示例，给出各字段计入规则及本地题单映射，不向通道传入本地信息。

## Verification

- [x] 2.1 换图、等长换题、加长题面及拆题，逐项对比独立期望值、预检、回调和临时库。验证等长异组、同组多次尝试、旧行及中间版库。
- [x] 2.2 核对预检零发送零统计、停记和失败路径、脱敏字段、实际通道请求及附件读取次数。运行 `bun run gate --plugin extensions/system-one` 和[消费项目专项](../../docs/testing/integrations.md#离线安装-system-one-消费项目)。
- [x] 2.3 按[知识交接](../../docs/records/README.md#交付前反查)记录计量约定、分组复验、制品和未测范围，分开报告 #27 与 #28 的结果。
