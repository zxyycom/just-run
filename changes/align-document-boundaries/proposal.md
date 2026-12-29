# Proposal

这份计划跟踪从构建报告到交付的文档校验修复。

## Why

[根清单专项](../../docs/records/investigations/261229-trace-bun-metafile-limit.md)里，Bun 已生成制品，JR 却把依赖报告当作请求拒绝。
反过来，JR 生成的清单和交接后的请求可能到下一步才被拒绝。

## Outcome

工具元数据增长时，构建、选包和交付仍按真实内容判断。生成 JR 文档时，在对外生效前按读者的规则验收。

## Scope

### Intended Change

区分构建记录、Node 包与 pnpm 锁、JR 项目清单和请求。复核从解析、复制、改写到展开的整条路径，沿用各自的格式、判重和字段校验。

### Resulting Impacts

复核发布、随版动作、包内清单、安装缓存、离线快照和附件交接。保持锁、安装身份、平台约束和原有请求限额。

## Success Criteria

- 原失败布局能完成根清单构建；大报告能发布出可用的小清单。
- 仅增加无关元数据不会改变包身份或平台判定。真实约束、损坏和重复键仍被识别。
- 改写清单、数据引用来源或附件请求后无法解析或展开时，在发布、提交依赖变更、交付归档或首次上传前失败。
- 旧安装器不再用于制作新包；新安装器能读取已有的正常格式 1、2 归档。

## Affected Owners

[文档解析](../../plugins/dsl/README.md)、[附件交接](../../plugins/inputs/README.md)、[构建](../../plugins/build/README.md)与随版脚本、[声明](../../plugins/declarations/README.md)、[来源](../../plugins/sources/README.md)、[安装](../../plugins/install/README.md)、[pnpm](../../plugins/pnpm/README.md)、[托管](../../plugins/service/README.md)、[离线交付](../../plugins/delivery/README.md)。
