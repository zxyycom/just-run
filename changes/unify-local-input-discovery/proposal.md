# Proposal

本计划让 Inputs 和 Remote 共用本地输入识别规则，由各提交入口决定拒绝还是交接。

## Why

[Inputs](../../plugins/inputs/inputs.ts) 和 [Remote](../../plugins/service/remote/remote.ts) 各自解码槽表、判断父子调用边界。
[提交通道](../../plugins/service/remote/channel.ts)另列来源名。漏改一处就可能误读业务数据，或把本地路径直接发给服务。

## Outcome

相同有效请求和目标槽表下，两端认出相同的可达本地输入。Remote 拒绝这类请求；Service 客户端核准整批后才读原件、补件并提交内容引用。

## Scope

### Intended Change

- 复用已稳定的值和槽位导出，统一来源初筛、槽表解码和展开后的槽位遍历。具体来源只由交接逻辑解释。
- 分开请求文档、原样字符串与附件处理。保留请求、解析器和提交接口，不改协议或调度规则。

### Resulting Impacts

- CLI 保留路径基准和标准输入的单次使用限制。服务客户端保留查询时机、授权范围和失败归因。
- 复核独立消费和 Runtime 地址入口，按实际用法同步插件清单、说明与测试。

## Success Criteria

- 未启用交接且无来源键时不查 `/slots`。同名键在槽外仍是数据；移入可达槽位后，Remote 不读不提交，获授权的客户端只替换该处。
- 后项缺授权，前项也不读取或上传。调用方能区分坏槽表、本地失败和提交后受理不明。
- 只读请求不加载附件摘要或暂存实现；只按 Remote 生产依赖能提交普通值并续查。

## Affected Owners

- [Inputs](../../plugins/inputs/README.md)：请求来源、标准输入和附件准备。
- [Service](../../plugins/service/docs/requests/files.md) 与 [Remote](../../plugins/service/remote/README.md)：授权、提交和诊断。
- [Contracts](../../plugins/contracts/README.md) 与 [DSL](../../plugins/dsl/README.md)：通用槽位和请求展开。
- [Runtime 地址入口](../../plugins/runtime/remote.ts)：按值调用与续查。
