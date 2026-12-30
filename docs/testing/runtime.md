# 验证程序接口和接入

[文档导航](../document-navigation.md) · [复跑入口](strategy.md#维护与复跑) · [隔离与证据](strategy.md#隔离与证据)

从 JR 根目录运行。先确定使用方拿到的是源码项目、Node 库还是跨语言客户端。涉及服务端启停、授权或归档，另看[验证托管服务](service.md)。

## 项目与常驻应用

常规测试按[领域补验](strategy.md#选择检查)，也可单独运行，例如 `node --test tests/execution/handoff.test.ts`。

| 核对目标 | 常规测试 |
| --- | --- |
| 嵌套深度 | [同级异步分支独立计层，跨 Runtime 求键、取值与回调共用深度](../../tests/execution/depth.test.ts) · [跨 Settings 包副本计层](entrypoints.md#核对插件设置) |
| 定向查找与复用 | [重名、循环、并发首调和契约复用](../../tests/projects/targeted-loading.test.ts) · [跨项目转导与不同入口失败后的初始化次数](../../tests/projects/runtime-boundary.test.ts) |
| 实例与数据 | [共享、依赖回滚与关闭](../../tests/hosting/lifecycle.test.ts) · [跨绑定隔离与修订冲突](../../tests/execution/data-access.test.ts) · [传值交接](../../tests/execution/independent-runtime.test.ts) · [借用、增量与漏报恢复](../../tests/execution/handoff.test.ts) |
| 服务调用方 | [同键读取](../../tests/service/consumer.test.ts) · [嵌套调用与取消](../../tests/service/entrypoints.test.ts) · [事件订阅与计时](../../tests/service/events.test.ts) · [事件动作的采样、发送与取消](../../tests/service/event-actions.test.ts) |

要跨进程观察时，再选择：

- **项目外调用**：[`node tests/service/consumer.integration.ts`](../../tests/service/consumer.integration.ts) 在 JR 项目之外运行[测试命令](../../tests/service/consumer-cli.ts)，对照本地组合与双进程共享额度，区分停止等待与撤销申请，闲退后按原号查单。临时目录需位于 JR 项目之外。
- **采样与重连**：[服务测量请求](../../requests/measure-service.yaml)中的 `serviceBench.monitor` 用临时宿主和父子进程对照托管进度、实例内存与断开重连。

## 打包和消费 Node 库

先按[源码准备](../development/setup.md#从本仓运行)恢复依赖。按验证目标选择：

- **普通 Node 库**：[`node tests/distribution/node-library.integration.ts`](../../tests/distribution/node-library.integration.ts) 对照纯模块包与混合项目，核对公开入口和严格类型消费。
- **Runtime**：[`node tests/service/embed-runtime.integration.ts`](../../tests/service/embed-runtime.integration.ts) 自行打包，在仓库外离线安装并执行随包示例。
  核对类型、三种环境、合成应用、取消、关闭和丢回执后续查。比较首调与重复调用见[性能读数](../development/performance.md#入口与重复调用)。
- **Settings**：[`node --test tests/integrations/settings-package.test.ts`](../../tests/integrations/settings-package.test.ts) 核对随版包的取值、类型与独立命令构建。

改动 Contracts 的类型或转导时，核对 [Runtime](../../plugins/runtime/tsconfig.build.json) 和 [Settings](../../plugins/settings/tsconfig.build.json) 的 `noResolve` 构建输入：

1. 分别运行 `node node_modules/typescript/bin/tsc --showConfig -p <配置文件>`。
   确认两份配置的 `files` 都包含 `../contracts/model.ts` 和它引用的 `../contracts/values.ts`。
2. 分别运行上面的 Runtime 和 Settings 测试，在仓库外检查制品调用方（`--strict --noEmit --module NodeNext`）。无需另装 `@just-run/contracts` 或跳过声明检查。

要把 Runtime 交给 JS/TS 应用，运行 `bun run pack:runtime <新输出目录>`。
生成的 `just-run-runtime-<版本>.tgz` 含类型、示例和[调用说明](../../plugins/runtime/README.md)。

## 跨语言续查

- **只检查插件**：[`node --test tests/distribution/client-project.test.ts`](../../tests/distribution/client-project.test.ts) 分别构建、安装两个项目，移走发行源后核对定位结果和包文件。
- **验证跨语言调用**：运行 [`node tests/service/clients.integration.ts`](../../tests/service/clients.integration.ts)。
  传入完整构建目录（例如 `dist`）时，从该目录取说明、客户端包和计数示例；省略参数则从源码取。驱动和原生测试始终来自仓库。

跨语言调用需要 Python 3.11+（Windows 用 `python`，其他平台用 `python3`）、支持 `--python` 的 pip、venv 和已安装的[构建依赖](../../plugins/client-python/pyproject.toml)。
另备支持 2024 edition 的 Rust、Cargo 和离线依赖缓存。

脚本从[客户端指南](../../plugins/service/docs/clients/python-rust.md)取两种语言的提交示例和应用清单，在临时目录离线装包、编译并用回环服务互查原单。
要验证已安装的服务动作，另跑[服务交付](service.md#用制品复跑)。
