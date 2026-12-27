# 哪些小插件需要调整职责？

状态：已拆分为七项 Change · 2026-12-27

## 起因

[Capabilities](../../../plugins/capabilities/README.md) 只比较传入的声明和条件。它从 Contracts 取普通对象判断和错误路径拼接，源码使用者因此要同时准备两个项目。
反过来，[Distribution](../../../plugins/distribution/README.md) 虽然只有少量转发和组合代码，却让普通构建可以单独使用。二者都很小，处理方式不同。

## 取舍

- [每个核心插件都要说明用途](../decisions/261227-describe-every-core-plugin.md)。一项能力只需一个函数时，说明可以很短。清单能说明项目，公开动作则要有实际调用需求。
- [按入口核对依赖](../decisions/261226-verify-independence-per-entry.md)。用第二个项目检查一次调用加载什么、按声明恢复需要什么、交付物能否脱离源码使用。三者分别给证据。
- 先看同一判断是否由多处维护，或一个使用方是否被迫引入另一个使用方的实现。保留 Time、Metrics、审阅工具和开发探针的独立用途，按实际问题调整内部模块或包关系。

## 推进顺序

先做 1、2，再按 3、4、5 的顺序整合，最后用 6 验收主线组合。7 是独立的媒体交付工作，可在 1 后并行。
用 `bun run change show changes/<名称>` 查看对应计划，实施进度以各自任务为准。

| 顺序 | Change 名称 | 交给下一步的结果 |
| --- | --- | --- |
| 1 | `complete-core-plugin-guides` | 补齐核心插件的说明，以真实公开入口作为后续对照 |
| 2 | `separate-value-and-action-contracts` | 分清基础值操作、绑定与预检，让下游能选对复用入口 |
| 3 | `unify-local-input-discovery` | 两类客户端一致识别本地输入，按各自权限决定拒绝或交接 |
| 4 | `scope-file-and-package-rules` | 共享文件操作与包名规则，诊断和来源选择由各自调用方负责 |
| 5 | `isolate-event-service-adapters` | 事件和计时可单用，服务适配仍能按原动作交付 |
| 6 | `verify-assembly-entry-dependencies` | 核对 Launcher 和 Distribution 组合代价，复验独立消费及完整 JR |
| 7 | `maintain-one-media-python-adapter` | 四个媒体工具共用一处维护的适配实现，各自可独立交付 |

### 如何衔接

- 第 2 项先稳定下游要用的值判断和槽位接口。第 3 至 5 项可分别调查，修改 Service、共享依赖及锁时按顺序合入，复跑上一项受影响的用例。
- 第 6 项以合并后的主线为准。若第 7 项改到主线构建或资源准备，也要在该变更上复验相应交付路径。
- 各项独立验收。每次调整都要让[插件说明](../../development/documentation.md)与实现同步，用[编码规范](../../development/coding-style.md)复核是否引入多余抽象，按[测试策略](../../testing/strategy.md)保留能区分正误的用例。
