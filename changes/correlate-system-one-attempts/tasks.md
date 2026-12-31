# Tasks

用相同业务输入与不同事前标识分别验收两种统计目标。见[逐笔核对与制品证据](design.md#implementation-observations)，2.3 的插件门禁由点名 System One 的组合门禁覆盖。

## Readiness

- [x] 0.1 用[离线示例](../../plugins/extensions/system-one/examples/offline/jr.yaml)、临时空库和含旧行的库复现乱序与丢回包。核对文件、JR 和已交付回调对额外字段的限制。

## Implementation

- [x] 1.1 明确可选标识、校验、详细输出和脱敏事件约定；保持旧输入、回执及供应商请求不变。
- [x] 1.2 接入现有观察与 SQLite 写入路径，保留旧行、独立主键及停记优先级；处理并发初始化和写入失败。
- [x] 1.3 同步插件说明、Schema 和离线演练，示范发送前保存、事后查询、重号歧义和查无记录的边界。

## Verification

- [x] 2.1 让模拟通道反序结算，分别查 SQLite 与回调；覆盖丢回包、重号、非法值、预检、发送前后取消、传输或解码失败，核对行数、标识和发送次数。
- [x] 2.2 对照未指定、停记、观察动作失败、旧库并发追加和可选依赖缺席。检查供应商头与正文不变、无原文泄露、目标不回退且不补发。
- [x] 2.3 运行 `bun run gate --plugin extensions/system-one` 和[离线制品验收](../../docs/testing/integrations.md#离线安装-system-one-消费项目)。核对与 #28 的兼容及[知识交接](../../docs/records/README.md#交付前反查)，记录实际平台和未测项。
