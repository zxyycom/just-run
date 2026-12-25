# Design

保留场景自己的输入和观察量，共用探针仅负责可复用的测量工作。

## Context

集中式基准目录混合多个领域实现和共用探针。

## Goals / Non-Goals

七类场景可从开发项目调用，正式交付默认排除。本轮只验收本地实现与制品。

## Decisions

### Intended Change

按领域迁移场景，共享采样工具，根清单通过开发依赖和请求组合。

### Resulting Impacts

调整选测、测试辅助与性能复现说明。按请求复验场景与开发依赖的交付边界。

## Risks / Trade-offs

平台与负载会影响数值，以可运行与结果语义为准，不设耗时阈值。

## Open Questions

无。

## Implementation Observations

实现见 `209831b`。五个领域的测量项目通过根清单的开发绑定组合。
共用探针负责临时工作区、子进程和回环地址。领域内的存储和调度测量仍随源码运行。
复跑路径见[性能测量](../../docs/development/performance.md)。

- 在离线恢复的源码副本用 `node plugins/launcher/main.ts` 分别调用 `measure-startup`、`measure-runtime`、`measure-execution`、`measure-service`。
  启动自检跑完 3 次；入口、交接、争用、持久化和服务采样均返回对应报告。
- `bun run just-run preview requests/measure-native-process.yaml` 得到 `nativeBench.media`、次数 3。
  传入次数 1 被输入契约拒绝。真实执行传递了 `spawnSync ffmpeg ENOENT`；本机缺 FFmpeg，未测媒体耗时。
- `bun run build <目录>` 后核对 build.json 和实际资源，均不含测量入口和开发探针。
  复跑 `node --test tests/projects/development-gate.test.ts tests/projects/development-probes.test.ts`，7 项通过。

Linux x64，Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。
`bun run gate --all --plugin extensions/system-one --plugin extensions/magpie --plugin extensions/mihomo` 14/14 通过。
未验 Windows，未推送或发布。
