# 验证程序接口和接入

[文档导航](../document-navigation.md) · [复跑入口](../development/guide.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

从 JR 根目录运行。先确定使用方拿到的是源码项目、Node 库还是跨语言客户端。涉及服务端启停、授权或归档，另看[验证托管服务](service.md)。

## 项目与常驻应用

| 核对目标 | 命令与观察点 |
| --- | --- |
| 定向查找与复用 | [`node workflows/targeted-loading.ts`](../../workflows/targeted-loading.ts) 对照查询与执行，查重名、循环、并发首调和契约复用；[`node workflows/runtime-boundary.ts`](../../workflows/runtime-boundary.ts) 查跨项目转导与不同入口失败后的初始化次数 |
| 生命周期与数据 | [`node workflows/lifecycle.ts`](../../workflows/lifecycle.ts) 查共享、依赖回滚与关闭；[`node workflows/data-access.ts`](../../workflows/data-access.ts) 查不同提供方、修订冲突和借用 |
| 交接与恢复 | [`node workflows/handoff.ts`](../../workflows/handoff.ts) 对照传值、借用、增量与漏报恢复；[`node workflows/system-monitor.ts`](../../workflows/system-monitor.ts) 用临时宿主和父子进程对照托管进度、实例内存与断开重连 |
| 项目外调用 | [`node workflows/consumer.ts`](../../workflows/consumer.ts) 从项目外运行[测试命令](../../workflows/consumer-cli.ts)，对照本地组合与双进程共享额度，区分停止等待与撤销申请、并发合并与成功缓存，闲退后按原号查单 |

## 打包和消费 Node 库

CLI 发行版带说明和示例；给 JS/TS 应用提供 ESM 库时，准备 pnpm 11.9.0 和 Bun，单独运行 `bun run pack:runtime <新输出目录>`。把生成的 `just-run-runtime-<版本>.tgz` 交给使用方，其中含类型、示例和[调用说明](../../packages/runtime/README.md)。

运行 [`node workflows/embed-runtime.ts`](../../workflows/embed-runtime.ts) 会自行打包，在全新消费目录离线安装，运行随包示例和严格类型检查。核对三种环境、合成应用、取消、关闭和丢回执后续查。它验证本次源码打出的包；需要比较首次和重复调用时，见[性能读数](../development/performance.md#入口与重复调用)。

## 跨语言续查

准备 Python 3.11+（Windows 用 `python`，其他平台用 `python3`）、支持 `--python` 的 pip、venv 和已安装的[构建依赖](../../clients/python/pyproject.toml)，另备支持 2024 edition 的 Rust、Cargo 和离线依赖缓存。

- [`node workflows/clients.ts`](../../workflows/clients.ts) 默认使用仓库的[客户端说明](../service/clients.md)与客户端文件。脚本提取首个 `python`、`toml` 和 `rust` 代码块，在临时目录离线装包、编译并用回环服务互查原单。维护示例时保留这三个代码块的可执行性。
- [`node workflows/clients.ts dist`](../../workflows/clients.ts) 改用**完整构建目录**中的说明、客户端文件与计数示例。测试驱动及本地测试仍来自仓库；验证已安装的服务动作另跑[服务交付](service.md#用制品复跑)。
