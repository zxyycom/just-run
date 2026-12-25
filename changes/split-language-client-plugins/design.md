# Design

语言工具链负责本语言的构建，JR 负责发现与交付。

## Context

聚合的客户端目录不能分别描述 Python 和 Rust 包。

## Goals / Non-Goals

两个原生包各有 JR 声明，安装用户仍按语言找到包。本轮只验收本地实现与制品。

## Decisions

### Intended Change

按语言拆开源码、原生测试、资源入口和使用说明。

### Resulting Impacts

更新随版映射、源码导航与检查范围。分别验证项目发现、客户端资源与安装版可用性。

## Risks / Trade-offs

防止把本地编译缓存、测试环境带进发行资源。

## Open Questions

无。

## Implementation Observations

实现见 `5f0b912`。[客户端说明](../../docs/service/clients.md)按语言选择不同插件，`locate` 返回原生包和清单路径。
完整发行版仍在 `clients/python`、`clients/rust` 交付，取消聚合清单。

- `node --test tests/distribution/client-project.test.ts` 分别安装两个项目，移走发行源后定位包文件成功。
- `node tests/distribution/tool-actions.integration.ts <目录>` 从安装版调用两个定位动作，核对包清单、源码、Python 类型标记和 Rust 锁文件。
- Python unittest 与 Rust `cargo test --frozen` 各 2 项通过。
  本机缺少构建要求的 setuptools 82.0.1，`node tests/service/clients.integration.ts` 在 wheel 构建阶段停止。
  在临时副本仅把 wheel 安装替换为复制 Python 包到隔离环境，分别以源码和完整制品复跑。
  两份文档示例、40 组异常响应与双向回环续查均通过。这不覆盖 wheel 构建或安装。

Linux x64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie --plugin extensions/mihomo` 14/14 通过。
未验 Windows，未推送或发布。
