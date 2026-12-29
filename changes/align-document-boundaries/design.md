# Design

由知道数据用途的读写方选择解析规则。

## Context

同一扩展名可以表示 [JR 文档](../../plugins/dsl/docs/requests.md#文件格式)、工具元数据或制品记录。构建报告会重复记录依赖路径，清单经展开和重写也会改变大小。

## Goals / Non-Goals

解决误拒、平台误判和已知的写出后不可读问题。沿用现行格式、数据引用预算、版本写回限制和归档协议。

## Decisions

### Intended Change

按[数据用途](../../docs/records/decisions/261229-apply-document-limits-by-purpose.md)选择约束。工具报告和 Node 包读取严格 JSON。pnpm 制包按包清单复制元数据，保留调用前后的副本隔离和丢值检查。生产锁使用能识别重复键的 YAML 解析。各消费方继续核对自己使用的字段、摘要和平台要求。

### Resulting Impacts

生成方按实际目标检查 JR 文档，包括临时版本清单、随版与包内清单、缓存、离线快照及替换本地附件后的请求。解析检查文本字节和结构，展开另计引用、来源路径和生成结果。按[交付字段约定](../../docs/records/decisions/261226-preserve-manifest-fields-by-default.md)保留扩展数据。

pnpm 可能重排 `package.json`。制包时仅对实际读取它的 JR 清单按归档原文再展开。变更依赖时，在原有回滚事务内复核写回结果，即使 `jr.yaml` 未改也要读取最新的引用数据。

## Risks / Trade-offs

大报告仍按文件大小占用内存，避免按查询重复解析。首次上传前仅复核实际补传的整批任务。旧安装器拒绝含大型包清单或生产锁的通用归档，因此打包时检查随包安装器的读取能力，沿用归档格式 1、2。

## Open Questions

无。
