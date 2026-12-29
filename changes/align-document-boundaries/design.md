# Design

由知道数据用途的读写方选择解析规则。

## Context

同一扩展名可以表示 [JR 文档](../../plugins/dsl/docs/requests.md#文件格式)、工具元数据或制品记录。构建报告会重复记录依赖路径，清单经展开和重写也会改变大小。

## Goals / Non-Goals

解决误拒、平台误判和已知的写出后不可读问题。沿用现行格式、数据引用预算、版本写回限制和归档协议。

## Decisions

### Intended Change

工具报告和 Node 包读取严格 JSON。pnpm 锁使用能识别重复键的 YAML 解析。各消费方继续核对自己使用的字段、摘要和平台要求。

### Resulting Impacts

生成方按实际目标检查 JR 文档，包括临时版本清单、随版与包内清单、缓存、离线快照及替换本地附件后的请求。按[交付字段约定](../../docs/records/decisions/261226-preserve-manifest-fields-by-default.md)保留扩展数据。

## Risks / Trade-offs

大报告仍按文件大小占用内存，避免额外复制和按查询重复解析。新制品的安装验证以配套安装器为准，核对旧安装器对边界输入的行为。

## Open Questions

无。
