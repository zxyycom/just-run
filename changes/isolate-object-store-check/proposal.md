# Proposal

本计划处理 [#24](https://github.com/zxyycom/just-run/issues/24)：让应用直接从完整 object-store 发行件组合并托管离线核验动作。

## Why

在 `5faa2ea` 的[制品对照](../../docs/records/investigations/261228-compare-hosted-plugin-artifacts.md)中，只选 `check` 仍会交付同一个 `actions.mjs`。它包含 CLI 默认设置间接引入的变量导入，导致托管在预览阶段就拒绝，使用方被迫自行重建。

## Outcome

消费者按锁恢复发行件并离线安装后，无需插件源码或 R2 账户，就能通过只读 YAML 组合核对托管附件。

## Scope

### Intended Change

让公开 check 直接指向可独立构建的实现，复用原有文件读取、槽位与限额逻辑，与 CLI 配置选择及远端功能分开。

### Resulting Impacts

检查源码清单、包文件列表、发行路径、离线快照及托管依赖冻结。保留动作名、示例、契约、只读标记和 CLI 用法，不放宽托管检查或改变全仓构建默认值。

## Success Criteria

- 从完整发行件按锁恢复并打包，在移开源码和发行源后安装；preview-attach 和 attach 均通过。
- 缺件失败；两个引用指向同一份 5 字节内容时返回 `{files: 2, distinct: 1, bytes: 5}`，不访问远端。
- 可收集的字面量延迟导入仍允许，变量导入仍在接入阶段被拒绝并指向模块。

## Affected Owners

[插件清单](../../plugins/extensions/object-store/jr.yaml)、[实现](../../plugins/extensions/object-store/check.ts)、[包清单](../../plugins/extensions/object-store/package.json)、[构建](../../plugins/build/index.ts)和[托管依赖](../../plugins/service/state/files.ts)。
