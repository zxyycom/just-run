# Design

用全局项目按需生成插件设置。

## Context

[全局项目取值](../../docs/records/decisions/261225-produce-settings-with-global-jr-requests.md)和[按需读取](../../docs/records/decisions/261225-select-settings-by-demand.md)已确认。现有 resolve 先读静态各层再合并。

## Goals / Non-Goals

处理插件专属与共用设置目录中的请求，复用已有声明、来源控制和 JR 的单次组合。保留普通设置文件、同步入口和受信凭据通道。

## Decisions

### Intended Change

同一 resolve 接受字段选择或原有显式参数。受信文件旁的 .jr 目录按文件声明 provides 和 load，剥离取值元数据后由 JR 在全局项目中执行单个 run。先排除无关及完全覆盖的来源，校验结果后再按层合并。

### Resulting Impacts

管理命令需区分待取值和实际值。随版 Settings 包与独立模块必须能在仓库外使用；同步读取不执行异步请求。

## Risks / Trade-offs

一次返回多个字段时只能跳过整个请求。并发首次读取各自计算，可能重复执行；同一实例后续只复用最先成功的来源结果，覆盖值按本次合并。配置目录不得将普通项目输入提升为全局操作。

## Open Questions

无。

## Implementation Observations

- 分开预检与取值，按顶层字段和来源顺序过滤。对请求自身的直接或间接递归报错，不跟踪其他调用。挂起首次读取的用例在共享计算时超时，改用完成值后，第二次读取可在放行前返回。
- Linux x86_64、Node 26.8.2、Bun 1.4.4：`node --test tests/projects/settings-*.test.ts tests/distribution/settings.test.ts tests/integrations/settings-package.test.ts plugins/system-one/test/*.test.ts` 共 132 项通过。独立 Node 包和移开作者目录后的命令均能读取静态值与全局动作结果。
- `bun run check`、`bun run gate --all --plugin system-one --plugin magpie`（14/14）、`node tests/distribution/build.integration.ts` 与 `node tests/distribution/bootstrap.integration.ts <构建目录>` 通过。使用隔离目录；未覆盖 Windows。
