# Design

让项目请求准备发行物。

## Context

只有 CLI 能写本地发行源，其他项目还要重做交付清单。见[长期依据](../../docs/records/decisions/261225-reuse-versioning-and-release-actions.md)。

## Goals / Non-Goals

第二个项目能通过随版工具准备本地发行源和可核验的附件。只使用隔离环境验收。

## Decisions

### Intended Change

公开本地发布和校验清单动作，复用制品检查和既有请求机制。

### Resulting Impacts

JR 自身和外部项目使用相同的公开入口；交付随版文档。

## Risks / Trade-offs

制品不匹配或重发同版要失败；校验清单只处理显式文件。

## Open Questions

无。

## Implementation Observations

- [随版动作](../../docs/distribution/build.md#在请求中选择构建目标)按需组合，不调用作者的同名命令。附件按文件名排序并逐项流式计算摘要。
- Linux x64、Node.js 24.18.0、pnpm 11.9.0：`bun run build <新目录>` 后运行 `node tests/distribution/tool-actions.integration.ts <新目录>` 和 `bootstrap.integration.ts`。安装后移走本地发行源，以 `make` 绑定随版插件，完成第二个项目的版本核对、独立构建、发布、生成和复验摘要，实际启动交付命令。
- `node tests/distribution/artifact-build.integration.ts` 和 `node --test tests/distribution/checksums.test.ts` 通过。核对临时版本与源码不符、重复发布、附件替换和清单缺项的失败路径。
