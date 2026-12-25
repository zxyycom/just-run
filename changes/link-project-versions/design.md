# Design

项目显式联动版本。

## Context

独立插件只依赖随版库，替换相同字面量会误改它的版本。见[长期依据](../../docs/records/decisions/261225-resolve-linked-versions-for-release.md)。

## Goals / Non-Goals

作者能检查或更新选定来源，并能在不修改源码的情况下试构建。只使用隔离环境验收。

## Decisions

### Intended Change

公开版本动作；构建和制包接收临时版本及适用的精确依赖。

### Resulting Impacts

覆盖引用式清单、独立插件版本及 Settings 同版交付；保留使用方的锁。

## Risks / Trade-offs

按项目边界预查写入集合；试构建使用独立的定义副本。

## Open Questions

无。

## Implementation Observations

- 入口：[版本动作](../../docs/distribution/versions.md)和[临时制包](../../docs/distribution/package.md#临时指定版本与跟随依赖)。按清单来源和字段位置改写，避免重排 YAML 或替换同值字段。
- Linux x64、Node.js 24.18.0：`node --test tests/distribution/{version.test,artifact-version.integration}.ts` 通过 9 项。核对引用、漂移、越界、预览与写回；解包确认试版号进入入口、资源和包清单，依赖跟随保留独立版本。
- 在临时双文件项目向第二次替换注入失败，第一次替换已回滚，原文件逐字一致且无临时文件。实际运行 `bun run release --set-version 0.3.0` 后再用 `--check-version` 核对，只有 JR、Settings 与八个明确选择的依赖联动，消费锁未变。
