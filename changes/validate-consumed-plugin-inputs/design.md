# Design

让独立调用只检查本次执行依赖的声明，完整对象仍可供其他插件取值。

## Context

[`localAction`](../../plugins/actions/index.ts) 用 `localFields` 枚举允许出现的键。普通项目请求经[动作解析](../../plugins/declarations/resolution.ts)读取绑定选项。
两条路径使用同一份动作数据，但前者还会因其他插件新增字段而失败。

## Goals / Non-Goals

落实[组合方选值、插件解释输入](../../docs/records/decisions/261225-locate-plugin-inputs-by-convention.md)。公共读取只负责提供数据，不对陌生字段分类。

## Decisions

### Intended Change

在 `localAction` 移除对整条声明的允许键检查。按[独立执行契约](../../tests/projects/actions-independent.test.ts)逐项处理：

- 动作上的 `permissions` 原来只靠 `localFields` 拒绝。由独立调用在加载前明确拒绝它和该入口不支持的授权、调度要求。
- 顶层 `runtime`、`auth`、`authorization`、`permissions`、`schedule`、`scheduler` 已有显式拒绝。保留部署路由、`hosted`、`limits`、`uses`、来源冲突和本地模块检查。
- 声明读取保留原对象。执行器只接收模块与绑定选项，动作只接收调用实参。

### Resulting Impacts

[依赖引用](../../plugins/sources/references.ts)的选源对象、[服务入口](../../plugins/declarations/services.ts)的动作与触发器选择、
[回调参数契约](../../plugins/contracts/bindings.ts)和[独立配置](../../plugins/local/modules.ts)各有明确消费方，继续各自校验。
本次修复的是对整条共享动作声明的拒绝，不据此改变这些专用输入。

## Risks / Trade-offs

把整表检查直接删掉会放过现有的受限样例。用有加载标记的模块比较受限动作和只增加附加数据的动作，覆盖嵌套调用。

## Open Questions

无。
