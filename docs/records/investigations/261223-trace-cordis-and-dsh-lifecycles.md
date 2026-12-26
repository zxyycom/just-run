---
title: "JR 插件系统该接入 Cordis，还是参考 DSH 的做法？"
id: "261223-trace-cordis-and-dsh-lifecycles"
formedAt: "2026-12-23T02:33:14Z"
question: "保持 JR 现有插件契约时，接入上游 Cordis 或 DSH 定制版能省掉哪些实现？哪些行为值得参考？"
tags:
  - "configuration"
  - "cordis"
  - "deepseek-harness"
  - "just-run"
  - "lifecycle"
  - "plugins"
relations:
  - type: "补充"
    target: "261223-evaluate-cordis-for-jr"
    summary: "增加上游基线和配置插件对照，评估替换 JR 现有职责的成本"
---

## 形成时背景

[首轮实验](261223-evaluate-cordis-for-jr.md)确认 Cordis 能在服务更换后重建监听。JR 也支持事件订阅，但很多插件只在执行动作时使用依赖。两者都能响应变化，差别在于变化发生后，框架要发起一次工作，还是持续管理一组插件的启停。

## 调查目的

评估 JR 自身的插件系统是否值得引入 Cordis。比较上游核心、DeepSeek Harness（DSH）定制包和保留 JR 实现三条路径，重点看保留现有契约后能删掉哪些代码、还需要维护哪些状态。

## 调查范围与依据

- 2026-12-23，Linux x86-64，Node.js 26.8.2、pnpm 12.4.2。对照上游 `cordis@4.0.0-rc.12`、`4.0.0-rc.16` 和 DSH 的 `@deepseek-ai/cordis@4.2.1`，另实测 DSH 的 Loader、Include。三版核心及配置实验条件分别见随附资源。
- JR `db4e855`、调度内核 `83bd051`。复跑 [lifecycle](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/lifecycle.ts)、[instance-usage](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/instance-usage.ts)、[data-access](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/data-access.ts) 和 [handoff](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/workflows/handoff.ts)，均通过。
- DSH 启动器、编辑器与热更新策略依据 [`dsh-v0.3.0-rc.4` 源码及文档](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.4/vendor/README.md)。未运行完整 DSH，也未实施 JR 底层替换。维护成本是对调用路径的判断。

## 调查结果与边界

**建议 JR 保留现有实现，参考 Cordis 和 DSH 的处理方式。** Cordis 最有价值的能力是随服务注册变化自动启停消费者。当前 JR 的常见路径是按需执行；引入这套能力会增加一份需要同步的运行状态，尚未找到能由它完整替代的 JR 模块。

### 执行时检查与持续监听

以插件 A 使用服务 B 为例，关键在于：**B 消失时，A 是否需要立即做出反应？**

| 需求 | 谁响应变化 | B 暂时不可用时 |
| --- | --- | --- |
| A 的动作执行时才需要 B | A 在使用 B 时检查结果 | 本次调用按业务契约报错或降级，下次执行重新判断 |
| B 发生变化时要执行一次 A 的动作 | JR [事件订阅](../../../plugins/service/docs/operations/events.md#选择触发条件)匹配观测，按规则触发工作 | 是否触发由上报与规则决定，执行时仍要处理 B 可能不可用的情况 |
| B 撤销时就要拆掉 A 的注册，B 回来后重建 | Cordis 跟踪声明了 `inject` 的插件 | 对正常运行的消费者执行清理，依赖重新满足后挂载；也可只让子插件跟随 |

三种行为可以组合。JR 的[固定实例依赖](../../../plugins/runtime/README.md#管理插件实例)在装配时就检查缺项和环；动作执行时才暴露的通常是外部能力是否可用。Cordis 也允许按需查询。它跟踪本地服务注册，外部故障要由提供方感知并反映出来。单看插件运行多久，无法判断是否需要动态装卸。

### 接入后仍要维护什么

| 候选接入点 | 可以交给 Cordis | JR 仍需承担的职责 |
| --- | --- | --- |
| 动作注册与加载 | 查找当前已注册的服务 | [普通函数绑定](../../../plugins/runtime/runtime.ts)、[请求预检与回调](../../../plugins/schema/preflight.ts)、按需加载和离线帮助。两份目录还要同步名称与版本 |
| 实例生命周期 | 按依赖启停，撤销插件注册 | [首次申请才启动、共享范围、持有者和借用关系](../../../plugins/runtime/README.md#管理插件实例)，以及[逐实例确认释放和归还额度](../decisions/261219-account-for-instance-usage-separately.md) |
| 在途调用 | rc.16 的 `fiber.task` 可等待显式登记的任务 | [本地环境关闭](../../../plugins/execution/local.ts)还需撤销本方排队、等待已开始的动作并排空执行引擎 |
| 配置与换版 | DSH 配套包可组合配置、更新部分字段 | [授权、修订切换和失败保留旧绑定](../../../plugins/service/docs/operations/attachments.md#选择实现与换版)，以及[按原绑定续查旧单](../decisions/261216-freeze-hosted-bindings-per-submission.md) |

最接近可替换的是实例管理。关键差异在于[清理失败的实际结果](261223-evaluate-cordis-for-jr.md#如何判断就绪和释放)：首轮测试的 DSH 4.2.1 和上游 rc.16 都能在清理抛错时正常结束卸载，而 JR 仍要保留未确认释放的额度。即使让 Cordis 驱动启停，JR 也得另行记录和核实每个实例的释放结果。

### 值得参考的两件事

1. **清理归属与时序**：DSH 的 P2 补丁处理了手动退订尚未完成、所属插件又被关闭的竞态。JR 已用 `lease.defer` 管理使用者的退订，用创建期 `defer` 管理实例资源。[调查时运行的生命周期用例](#调查范围与依据)可对照检查：重复关闭是否等到同一份清理完成，启动中断是否回收已取得的资源。
2. **换版失败的诊断**：实测 DSH Loader 可保留无效的新输入，同时旧实例仍用上次有效值运行；直到依赖重新注册、插件再次激活时才报启动失败。DSH 的配置编辑器另有写前校验。JR 可借鉴的是在诊断中分清请求的修订、当前生效的修订和失败原因。

### 何时重议接入

当 JR 有多个独立插件必须随同一服务反复启停，且已经在多处重复编写重接逻辑时，优先比较上游核心与这些具体实现。若能删除重复逻辑，并保持缺项诊断、并发申请、清理失败时的额度保留和旧单续查，再考虑接入。需要直接兼容 DSH 插件时，还须单独核对其依赖的宿主服务与配置栈。

## 随附资源

- [三版核心：依赖变化、清理竞态、在途调用与复现脚本](./_resources/261223-trace-cordis-and-dsh-lifecycles/core-lifecycle.md)
- [DSH 定制：补丁归属、配置实验与宿主失败策略](./_resources/261223-trace-cordis-and-dsh-lifecycles/dsh-customizations.md)
