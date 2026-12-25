# 验证程序接口和接入

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

从 JR 根目录运行。先确定使用方拿到的是源码项目、Node 库还是跨语言客户端。涉及服务端启停、授权或归档，另看[验证托管服务](service.md)。

## 项目与常驻应用

常规测试按[领域补验](../development/guide.md#选择检查)，也可单独运行，例如 `node --test tests/execution/handoff.test.ts`。

| 核对目标 | 常规测试 |
| --- | --- |
| 嵌套深度 | [独立保护器、求键取值与回调边界](../../tests/execution/depth.test.ts) · [设置请求跨打包副本延续深度](../../tests/integrations/settings-package.test.ts) |
| 定向查找与复用 | [重名、循环、并发首调和契约复用](../../tests/projects/targeted-loading.test.ts) · [跨项目转导与不同入口失败后的初始化次数](../../tests/projects/runtime-boundary.test.ts) |
| 实例与数据 | [共享、依赖回滚与关闭](../../tests/hosting/lifecycle.test.ts) · [不同提供方、修订冲突和借用](../../tests/execution/data-access.test.ts) · [传值、增量与漏报恢复](../../tests/execution/handoff.test.ts) |
| 服务调用方 | [同键读取](../../tests/service/consumer.test.ts) · [嵌套调用与取消](../../tests/service/entrypoints.test.ts) · [事件订阅与计时](../../tests/service/events.test.ts) |

要跨进程观察时，再选择：

- **项目外调用**：[`node tests/service/consumer.integration.ts`](../../tests/service/consumer.integration.ts) 在 JR 项目之外运行[测试命令](../../tests/service/consumer-cli.ts)，对照本地组合与双进程共享额度，区分停止等待与撤销申请，闲退后按原号查单。临时目录需位于 JR 项目之外。
- **采样与重连**：[`node benchmarks/system-monitor.ts`](../../benchmarks/system-monitor.ts) 用临时宿主和父子进程对照托管进度、实例内存与断开重连。

## 打包和消费 Node 库

CLI 发行版带说明和示例；给 JS/TS 应用提供 ESM 库时，准备 pnpm 11.9.0 和 Bun，单独运行 `bun run pack:runtime <新输出目录>`。把生成的 `just-run-runtime-<版本>.tgz` 交给使用方，其中含类型、示例和[调用说明](../../packages/runtime/README.md)。

运行 [`node tests/service/embed-runtime.integration.ts`](../../tests/service/embed-runtime.integration.ts) 会自行打包，在全新消费目录离线安装，运行随包示例和严格类型检查。核对三种环境、合成应用、取消、关闭和丢回执后续查。它验证本次源码打出的包；需要比较首次和重复调用时，见[性能读数](../development/performance.md#入口与重复调用)。

## 跨语言续查

准备 Python 3.11+（Windows 用 `python`，其他平台用 `python3`）、支持 `--python` 的 pip、venv 和已安装的[构建依赖](../../clients/python/pyproject.toml)，另备支持 2024 edition 的 Rust、Cargo 和离线依赖缓存。

- [`node tests/service/clients.integration.ts`](../../tests/service/clients.integration.ts) 默认使用仓库的[客户端说明](../service/clients.md)与客户端文件。脚本提取首个 `python`、`toml` 和 `rust` 代码块，在临时目录离线装包、编译并用回环服务互查原单。维护示例时保留这三个代码块的可执行性。
- [`node tests/service/clients.integration.ts dist`](../../tests/service/clients.integration.ts) 改用**完整构建目录**中的说明、客户端文件与计数示例。测试驱动及本地测试仍来自仓库；验证已安装的服务动作另跑[服务交付](service.md#用制品复跑)。
