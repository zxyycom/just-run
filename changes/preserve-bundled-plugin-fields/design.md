# Design

从源清单生成动作副本，按两个生成器实际交付的内容替换入口与路径。

## Context

[`entryInfo`](../../plugins/sources/metadata.ts) 分别决定说明和示例的回退来源。只看自带说明的动作，无法发现提供方信息丢失。

## Goals / Non-Goals

按[默认保留原则](../../docs/records/decisions/261226-preserve-manifest-fields-by-default.md)交付所选动作。提供方选择仍由随版构建脚本定义。

## Decisions

### Intended Change

| 生成器 | 动作与模块 | 资源和版本 |
| --- | --- | --- |
| [`bundledActions`](../../scripts/resources.ts) | 客户端、Events、Time 用提供方动作；Service 用指定子集。以构建记录替换动作定义，沿用内联契约 | 按返回的文件和资源清单写入提供方目录，版本取 `prepare` 入参 |
| [`toolActions`](../../scripts/tool-actions.ts) | 按 `providers` 选择，`actionMetadata` 处理契约，`module` 指向共享模块及其导出成员 | 版本取随版入参，资料由随版资源脚本映射，不运行作者资源生成器 |

两条路径都保留顶层回退值和选中动作的附加字段。删除已消费的作者命令、构建配置、开发与已内联绑定、本机部署、未交付的命令与服务入口及失效默认项。
模块依赖由编译结果提供；保留的数据不增加运行依赖。

### Resulting Impacts

按提供方、种类和公开名比较同一动作。随版版本和模块位置独立核对。构建记录中的自定义导出组保留一次，不计入动作数。

## Risks / Trade-offs

只补 `description` 会继续漏掉新字段。复制整份作者清单则可能引入指向包外的实现。用同一提供方同时验证这两种边界。

## Open Questions

无。
