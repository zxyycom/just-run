# Design

按宿主位置定位源码清单，调用目录只参与目标项目选择。

## Context

根目录同时维护命令实现、启动代码与文本模块声明。

## Goals / Non-Goals

根清单组合命令，源码与制品在任意工作目录使用一致的启动语义。本轮只验收本地实现与制品。

## Decisions

### Intended Change

把源码入口、环境检查、随版说明归给对应插件，审查仓库脚本。

### Resulting Impacts

更新脚本、选测和使用示例，保留安装后的资源路径。验证最近项目与全局选择、自检版本和独立文件说明。

## Risks / Trade-offs

源码读取当前项目值，制品必须保留构建时版本约束与说明。

## Open Questions

无。

## Implementation Observations

实现见 `9b60a03`。入口按 Launcher 位置选择源码宿主，工作目录只参与目标选择。
`check` 从宿主取得版本要求，`skill` 由说明插件提供。根项目保留组合与仓库准备策略；
构建引导切到 Node 调用构建插件，兼容 TypeScript 编译器接口。用法交接至[开发指南](../../docs/development/guide.md)。

- `node tests/distribution/root-manifest.integration.ts` 验证源码和改名单文件的同名命令分派、缺少命令时的失败、自检路径和版本。
- `node tests/distribution/build.integration.ts` 两轮自构建通过，独立文件可改名，输出的 Skill 与源码逐字一致。
- 完整构建目录执行 `node tests/installation/management-author.integration.ts <目录>`，移走源码后随版工具仍可用。
  `node tests/distribution/bootstrap.integration.ts <目录>` 验证全新安装、发现、预览及调用。
- `bun run docs` 在仓库与插件入口范围内没有发现不可达页。长度和可达性仍只作审阅提示。

Linux x64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie --plugin extensions/mihomo` 14/14 通过。
未验 Windows，未推送或发布。
