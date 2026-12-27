# 哪些小插件需要调整职责？

状态：已收束 · 2026-12-27

## 起因

[Capabilities](../../../plugins/capabilities/README.md) 只比较传入的声明和条件。它从 Contracts 取普通对象判断和错误路径拼接，源码使用者因此要同时准备两个项目。
反过来，[Distribution](../../../plugins/distribution/README.md) 虽然只有少量转发和组合代码，却让普通构建可以单独使用。二者都很小，处理方式不同。

## 取舍

- [每个核心插件都要说明用途](../decisions/261227-describe-every-core-plugin.md)。一项能力只需一个函数时，说明可以很短。清单能说明项目，公开动作则要有实际调用需求。
- [按入口核对依赖](../decisions/261226-verify-independence-per-entry.md)。用第二个项目检查一次调用加载什么、按声明恢复需要什么、交付物能否脱离源码使用。三者分别给证据。
- 先看同一判断是否由多处维护，或一个使用方是否被迫引入另一个使用方的实现。保留 Time、Metrics、审阅工具和开发探针的独立用途，按实际问题调整内部模块或包关系。

## 结论与去向

保留按入口独立使用的插件。先补齐核心插件的说明，再分离值工具，接着核对输入、路径与事件，最后验收默认组合。媒体工具的单次入口单独验证。

| 顺序 | Change 名称 | 可复核的结果 |
| --- | --- | --- |
| 1 | `complete-core-plugin-guides` | [说明检查](../../development/documentation.md#核对核心插件说明)覆盖嵌套库和原生客户端。Schema 与 Remote 清单只描述项目。 |
| 2 | `separate-value-and-action-contracts` | Capabilities 复用 [Contracts 值工具](../../../plugins/contracts/README.md#只处理值或检查模块)，匹配不加载动作模型。 |
| 3 | `unify-local-input-discovery` | [按目标槽位识别附件](../decisions/261218-separate-submission-from-input-transfer.md)，子调用只认自己的槽位。[Remote](../../../plugins/service/remote/README.md#按值提交新请求) 保留原请求中的调度引用，[Inputs](../../../plugins/inputs/README.md#只交接声明过的附件) 获准交接时返回展开后的请求。 |
| 4 | `scope-file-and-package-rules` | [Paths](../../../plugins/paths/README.md) 提供路径锁和包名判定。pnpm 验名无需 Sources，工作区和服务分别解释锁冲突。 |
| 5 | `isolate-event-service-adapters` | [Events](../../../plugins/events/README.md) 在本地取值，Service 客户端发送管理请求。时间计算与事件投递仍可单用。 |
| 6 | `verify-assembly-entry-dependencies` | [默认组合](../../architecture/assembly.md)保留完整分派与随版工具，单独查询和普通构建各自只需对应实现。 |
| 7 | `maintain-one-media-python-adapter` | 四个工具[共用一份实现](../decisions/261227-keep-media-adapters-local.md)，源码、插件包和独立命令各自带齐单次入口。 |

例如，移去动作模型仍能用 Capabilities 匹配，但直接消费它的源码仍要准备 Contracts。判断是否值得继续拆包，要看新的使用方能否少准备依赖，不能只看函数数目。
