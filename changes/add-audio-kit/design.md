# Design

取得指定声道的测量与片段，并能与画面事件对点。

## Context

按[插件组合约定](../../docs/plugins.md)提供普通项目。单看画面无法判断声画先后，混音会掩盖声道差异。

## Goals / Non-Goals

按源时钟处理轨道与声道，按需返回采样、静音、峰值、电平、起音和频谱，保留单位、时间与窗口。 具体使用项目决定素材来源和渠道参数。

## Decisions

### Intended Change

使用 `plugins/audio-kit/` 下的项目清单和配套资源提供实现。调用结果直接返回小数据，大文件传位置与必要元数据。直接给请求文件时，素材按文件所在目录解析。

### Resulting Impacts

在插件帮助中写出依赖、适用场景和失败恢复。用[插件包](../../docs/distribution.md#交付可组合的插件包)验证跨项目使用。

## Risks / Trade-offs

测量只说明信号变化。窗内多个瞬态可能合并，需要保留回听手段。

## Open Questions

无阻塞实施的待决项。
